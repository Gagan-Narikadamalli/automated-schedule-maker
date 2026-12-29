import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/api/auth";
import { connectToDatabase } from "@/lib/db";
import { Location } from "@/models/Location";
import { syncProfiles } from "@/features/scheduler/server/syncProfiles";
import { getCalendarSnapshot } from "@/features/scheduler/server/connectedCalendar";
export async function POST(request: Request) {
  const auth = await requireApiSession();
  if (auth.error) return auth.error;
  if (
    auth.session.role !== "ADMIN" ||
    !request.headers.get("content-type")?.includes("application/json")
  )
    return new Response(null, { status: 403 });
  try {
    const { locationId, date, source, choice } = await request.json();
    if (typeof locationId !== "string" || !/^\d{4}-\d\d-\d\d$/.test(date))
      throw Error();
    await connectToDatabase();
    const location = await Location.findOne({ _id: locationId, active: true });
    if (!location) throw Error();
    if (source === "CONNECTED" || source === "MANUAL")
      await Location.updateOne(
        { _id: locationId },
        { $set: { attendanceSource: source } },
      );
    else {
      const snapshot = await getCalendarSnapshot(location.code, date);
      if (
        !snapshot ||
        !snapshot.people.some(
          (p) => p.kind === choice?.kind && p.id === choice.id,
        ) ||
        typeof choice.target !== "string"
      )
        throw Error();
      await syncProfiles(locationId, snapshot, choice);
    }
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json(
      {
        error:
          "Unable to update availability. Refresh and review the calendar.",
      },
      { status: 409 },
    );
  }
}
