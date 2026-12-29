import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import {
  requireApiSession,
  sessionCanAccessLocation,
  forbiddenResponse,
} from "@/lib/api/auth";
import { connectToDatabase } from "@/lib/db";
import { Location } from "@/models/Location";
import { ScheduleAssignment } from "@/models/ScheduleAssignment";
import { UnplacedAssignment } from "@/models/UnplacedAssignment";
import { AuditLog } from "@/models/AuditLog";

export async function POST(request: Request) {
  const auth = await requireApiSession();
  if (auth.error) return auth.error;
  if (
    auth.session.role !== "ADMIN" ||
    !request.headers.get("content-type")?.includes("application/json")
  )
    return forbiddenResponse();
  const body = await request.json().catch(() => null);
  const { locationId, date, action, revision } = body ?? {};
  if (
    typeof locationId !== "string" ||
    !/^[a-f0-9]{24}$/i.test(locationId) ||
    typeof date !== "string" ||
    !/^\d{4}-\d\d-\d\d$/.test(date) ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date ||
    !["preview", "delete"].includes(action)
  )
    return NextResponse.json(
      { error: "Choose a clinic and valid date." },
      { status: 400 },
    );
  if (!sessionCanAccessLocation(auth.session, locationId))
    return forbiddenResponse();
  try {
    const db = await connectToDatabase();
    if (!(await Location.exists({ _id: locationId, active: true })))
      return forbiddenResponse();
    const result = await db.connection.transaction(async (session) => {
      const filter = { locationId, date };
      const assignments = await ScheduleAssignment.find(filter)
        .sort({ _id: 1 })
        .session(session)
        .lean();
      const gaps = await UnplacedAssignment.find({
        ...filter,
        status: "UNPLACED",
      })
        .sort({ _id: 1 })
        .session(session)
        .lean();
      const current = createHash("sha256")
        .update(JSON.stringify([filter, assignments, gaps]))
        .digest("hex");
      const counts = {
        revision: current,
        count: assignments.length,
        protectedCount: assignments.filter(
          (a) => a.source === "MANUAL" || a.locked || a.manuallyOverridden,
        ).length,
        gaps: gaps.length,
      };
      if (action === "preview") return counts;
      if (revision !== current || (!assignments.length && !gaps.length))
        return null;
      await ScheduleAssignment.deleteMany(
        { ...filter, _id: { $in: assignments.map((a) => a._id) } },
        { session },
      );
      await UnplacedAssignment.updateMany(
        { ...filter, _id: { $in: gaps.map((g) => g._id) } },
        {
          $set: {
            status: "RESOLVED",
            resolvedBy: auth.session.userId,
            resolvedAt: new Date(),
          },
        },
        { session },
      );
      await AuditLog.create(
        [
          {
            locationId,
            userId: auth.session.userId,
            action: "MANUAL_CLEAR",
            entityType: "SCHEDULE_DAY",
            entityId: date,
            summary:
              "Cleared " + assignments.length + " assignments on " + date + ".",
            before: { assignments, gaps },
          },
        ],
        { session },
      );
      return counts;
    });
    return result
      ? NextResponse.json(result)
      : NextResponse.json(
          { error: "The day has changed. Refresh and review it again." },
          { status: 409 },
        );
  } catch {
    return NextResponse.json(
      { error: "Could not complete the day operation. Refresh and try again." },
      { status: 500 },
    );
  }
}
