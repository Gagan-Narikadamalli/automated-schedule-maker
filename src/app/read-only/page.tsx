import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { validReader, MANAGER_COOKIE } from "@/lib/api/managerSession";
import { connectToDatabase } from "@/lib/db";
import { Location } from "@/models/Location";
import { Staff } from "@/models/Staff";
import { Client } from "@/models/Client";
import { ScheduleAssignment } from "@/models/ScheduleAssignment";
import SignOut from "./signOut";
export default async function ReadOnly({
  searchParams,
}: {
  searchParams: Promise<{ location?: string; date?: string }>;
}) {
  if (!validReader((await cookies()).get(MANAGER_COOKIE)?.value))
    redirect("/login");
  const query = await searchParams;
  const location =
    query.location === "PARSIPPANY" ? "PARSIPPANY" : "LIVINGSTON";
  const date =
    typeof query.date === "string" && /^\d{4}-\d\d-\d\d$/.test(query.date)
      ? query.date
      : new Intl.DateTimeFormat("sv-SE", {
          timeZone: "America/New_York",
        }).format(new Date());
  await connectToDatabase();
  const clinic = await Location.findOne({ code: location, active: true });
  const cells = clinic
    ? await ScheduleAssignment.find({ locationId: clinic._id, date })
        .populate({
          path: "staffId",
          model: Staff,
          select: "fullName",
          match: { locationId: clinic._id },
        })
        .populate({
          path: "clientId",
          model: Client,
          select: "displayCode",
          match: { locationId: clinic._id },
        })
        .sort({ startTime: 1 })
    : [];
  return (
    <main style={{ padding: 32 }}>
      <h1>Saved schedule · Read only</h1>
      <SignOut />
      <form>
        <select name="location" defaultValue={location}>
          <option>LIVINGSTON</option>
          <option>PARSIPPANY</option>
        </select>
        <input type="date" name="date" defaultValue={date} />
        <button>View schedule</button>
      </form>
      <table style={{ width: "100%", textAlign: "left" }}>
        <thead>
          <tr>
            <th>Time</th>
            <th>Staff</th>
            <th>Assignment</th>
          </tr>
        </thead>
        <tbody>
          {cells.map((a) => (
            <tr key={String(a._id)}>
              <td>{a.startTime}</td>
              <td>{a.staffId?.fullName?.split(" ")[0]}</td>
              <td>{a.clientId?.displayCode || a.assignmentType}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!cells.length && <p>No saved assignments.</p>}
    </main>
  );
}
