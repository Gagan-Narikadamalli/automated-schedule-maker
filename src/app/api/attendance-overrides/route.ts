import { POST as repair } from "@/app/api/schedule/repair/route";
import { signature } from "@/features/attendance/live";
import { NextResponse } from "next/server";
import { requireApiSession, sessionCanAccessLocation, sessionHasAnyRole, SCHEDULE_WRITE_ROLES, forbiddenResponse } from "@/lib/api/auth";
import { writeAuditLog } from "@/lib/api/audit";
import { connectToDatabase } from "@/lib/db";
import { AttendanceOverride } from "@/models/AttendanceOverride";
import { CallOut } from "@/models/CallOut";
import { ClientCallOut } from "@/models/ClientCallOut";
import { ClientAttendanceException } from "@/models/ClientAttendanceException";
import { Staff } from "@/models/Staff";
import { Client } from "@/models/Client";
import { ScheduleAssignment } from "@/models/ScheduleAssignment";

type AttendanceSelection = { personId: string; personType: "staff" | "client"; mode: "IN" | "OUT"; startTime: string; endTime: string };
const TIME = /^(?:[01]\d|2[0-3]):(?:00|30)$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_START = "08:00";
const DAY_END = "20:00";

function normalizedLegacyTime(value: string, fallback: string) {
  const time = value || fallback;
  return time < DAY_START ? DAY_START : time > DAY_END ? DAY_END : time;
}

export async function GET(request: Request) {
  return readAttendance(request,false);
}
async function readAttendance(request:Request, holdingLease:boolean) {
  const auth = await requireApiSession();
  if (auth.error) return auth.error;
  const search = new URL(request.url).searchParams;
  const locationId = search.get("locationId");
  const date = search.get("date");
  if (!locationId || !date || !DATE.test(date)) return NextResponse.json({ error: "Valid location and date are required." }, { status: 400 });
  if (!sessionCanAccessLocation(auth.session, locationId)) return forbiddenResponse();
  try {
    const db=await connectToDatabase();
    if(!holdingLease && await db.connection.db!.collection<{_id:string;expires:Date}>("attendance_locks")
        .findOne({_id:locationId+":"+date,expires:{$gt:new Date()}}))
      return NextResponse.json({error:"Attendance repair is running. Retry shortly."},{status:409});
    const [saved, legacyStaff, legacyClients, legacyClientChanges] = await Promise.all([
      AttendanceOverride.find({ locationId, date }).lean(),
      CallOut.find({ locationId, date }).lean(),
      ClientCallOut.find({ locationId, date }).lean(),
      ClientAttendanceException.find({ locationId, date }).lean(),
    ]);
    const entries = new Map<string, AttendanceSelection>();
    for (const row of legacyStaff) {
      const personId = String(row.staffId);
      entries.set(`staff:${personId}`, { personType: "staff", personId, mode: "OUT",
        startTime: normalizedLegacyTime(String(row.startTime ?? ""), DAY_START),
        endTime: normalizedLegacyTime(String(row.endTime ?? ""), DAY_END) });
    }
    for (const row of legacyClients) {
      const personId = String(row.clientId);
      entries.set(`client:${personId}`, { personType: "client", personId, mode: "OUT", startTime: DAY_START, endTime: DAY_END });
    }
    for (const row of legacyClientChanges) {
      const personId = String(row.clientId);
      entries.set(`client:${personId}`, { personType: "client", personId,
        mode: row.changeType === "CALL_IN" ? "IN" : "OUT",
        startTime: normalizedLegacyTime(String(row.startTime ?? ""), DAY_START),
        endTime: normalizedLegacyTime(String(row.endTime ?? ""), DAY_END),
      });
    }
    for (const row of saved) {
      const item: AttendanceSelection = {
        personType: row.personType, personId: String(row.personId), mode: row.mode,
        startTime: row.startTime, endTime: row.endTime,
      };
      entries.set(`${item.personType}:${item.personId}`, item);
    }
    return NextResponse.json({ overrides: [...entries.values()] });
  } catch (error) {
    console.error("Failed to load attendance windows:", error);
    return NextResponse.json({ error: "Attendance windows could not be loaded." }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  const auth = await requireApiSession();
  if (auth.error) return auth.error;
  if (!sessionHasAnyRole(auth.session, SCHEDULE_WRITE_ROLES)) return forbiddenResponse();
  try {
    const body = await request.json() as { locationId?: string; date?: string; personType?: "staff" | "client"; previous?: AttendanceSelection[]; overrides?: AttendanceSelection[] };
    const { locationId, date, personType } = body;
    if (!locationId || !date || !DATE.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10)!==date || !["staff", "client"].includes(personType ?? "") || !Array.isArray(body.overrides)) {
      return NextResponse.json({ error: "A valid date, location, group and list are required." }, { status: 400 });
    }
    if (!sessionCanAccessLocation(auth.session, locationId)) return forbiddenResponse();
    const entries = body.overrides;
    if (entries.some((item) =>
      !item.personId || item.personType !== personType ||
      !["IN", "OUT"].includes(item.mode) ||
      !TIME.test(item.startTime) || !TIME.test(item.endTime) ||
      item.startTime < DAY_START || item.endTime > DAY_END || item.endTime <= item.startTime
    ) || new Set(entries.map((item) => item.personId)).size !== entries.length) {
      return NextResponse.json({ error: "Use one call-in or call-out per person, with 30-minute time boundaries between 8:00 AM and 8:00 PM." }, { status: 400 });
    }
    await connectToDatabase();
    const Model = personType === "staff" ? Staff : Client;
    const valid = await Model.find({ locationId, active: true, _id: { $in: entries.map((item) => item.personId) } }).select("_id").lean();
    if (valid.length !== entries.length) return NextResponse.json({ error: "One or more people are invalid or inactive at this location." }, { status: 400 });

    const db = await connectToDatabase();
    const leases = db.connection.db!.collection<{_id:string;expires:Date;owner:string}>("attendance_locks");
    const key = locationId + ":" + date;
    const owner = crypto.randomUUID();
    try {
      await leases.updateOne({ _id: key, expires: { $lte: new Date() } },
        { $set: { owner, expires: new Date(Date.now()+180000) } }, {upsert:true});
    } catch(error) {
      if ((error as {code?: number}).code===11000)
        return NextResponse.json({error:"This day is being updated. Refresh and try again."},{status:409});
      throw error;
    }
    try {
    if(Array.isArray(body.previous)){
      const fresh = await readAttendance(new Request("http://internal/api/attendance-overrides?"+new URLSearchParams({locationId,date})),true);
      if(!fresh.ok)return fresh;
      const current = (await fresh.json()).overrides as AttendanceSelection[];
      if(signature(current.filter(r=>r.personType===personType))!==signature(body.previous))
        return NextResponse.json({error:"Another manager changed attendance. Refresh before saving."},{status:409});
    }
    const hadSchedule=await ScheduleAssignment.exists({locationId,date});
    const before = await AttendanceOverride.find({ locationId, date, personType }).lean();
    const cleared = await db.connection.transaction(async session=>{
    await AttendanceOverride.deleteMany({ locationId, date, personType },{session});
    if (entries.length) await AttendanceOverride.insertMany(entries.map((item) => ({
      locationId, date, personType, personId: item.personId,
      mode: item.mode, startTime: item.startTime, endTime: item.endTime,
    })),{session});

    // Keep legacy staff call-out readers and the call-out repair path in sync.
    // Call-ins explicitly remove any existing legacy absence for this date.
    if (personType === "staff") {
      await CallOut.deleteMany({ locationId, date },{session});
      const absences = entries.filter((item) => item.mode === "OUT");
      if (absences.length) await CallOut.insertMany(absences.map((item) => ({
        locationId, date, staffId: item.personId, startTime: item.startTime, endTime: item.endTime,
        reason: "Call out", createdByUserId: auth.session.userId,
      })),{session});
    } else {
      // Client attendance is now slot-specific; full-day legacy absences are migrated.
      await ClientCallOut.deleteMany({ locationId, date },{session});
      await ClientAttendanceException.deleteMany({ locationId, date },{session});
    }
    // A confirmed absence supersedes even manually locked time blocks:
    // an unavailable person cannot keep assigned clients or breaks.
    const absenceWindows = entries.filter((item) => item.mode === "OUT");
    const invalidated = absenceWindows.map((item) => ({
      ...(personType === "staff" ? { staffId: item.personId } : { clientId: item.personId }),
      startTime: { $gte: item.startTime, $lt: item.endTime },
    }));
    const cleared = invalidated.length > 0
      ? await ScheduleAssignment.deleteMany({
          locationId, date, $or: invalidated,
        },{session})
      : { deletedCount: 0 };

      return {deletedCount:cleared.deletedCount};
    });
    let message="Attendance saved. No existing schedule to repair.";
    let repaired=false;
    if(hadSchedule){
      message="Attendance saved. Automatic repair failed. Run Minimal Fix to review coverage.";
      try{
        const response=await repair(new Request("http://internal/api/schedule/repair",{
          method:"POST",body:JSON.stringify({locationId,date,mode:"CALL_OUT"})
        }));
        const result=await response.json();
        if(response.ok && result.success){
          repaired=true;
          const remaining=result.uncoveredRequirements.length;
          message="Attendance saved. Added "+result.addedAssignmentCount+" blocks. "+
            (remaining?remaining+" uncovered blocks need review.":"All required blocks covered.");
          if(result.unplacedBreakStaffIds?.length)message+=" "+result.unplacedBreakStaffIds.length+" breaks need review.";
        }
      }catch{console.error("Attendance repair failed",date);}
    }
    await writeAuditLog({
      locationId, userId: auth.session.userId, action: "SYNC",
      entityType: "ATTENDANCE_OVERRIDES", entityId: `${personType}:${date}`,
      summary: `Updated ${entries.length} ${personType} attendance override(s) for ${date}.`,
      before, after: entries,
    });
    return NextResponse.json({ success: true, message, repaired, overrides: entries, clearedAssignmentCount: cleared.deletedCount });
    } finally { await leases.deleteOne({_id:key,owner}); }
  } catch (error) {
    console.error("Failed to save attendance windows:", error);
    return NextResponse.json({ error: "Attendance windows could not be saved." }, { status: 500 });
  }
}
