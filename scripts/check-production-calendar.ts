import { configuredManagerPassword } from "../src/lib/api/managerSession";
import { getCalendarSnapshot } from "../src/features/scheduler/server/connectedCalendar";

// Read only. Never print response bodies, exception details, credentials or roster data.
// A calendar outage must not prevent deploying fixes or using manual availability.
async function verifyConnections() {
  if (process.env.VERCEL_ENV !== "production") return;
  console.log("SOS readiness login", configuredManagerPassword() ? "configured" : "invalid");
  const date = new Intl.DateTimeFormat("sv-SE", {timeZone:"America/New_York"}).format(new Date());
  await Promise.all(["PARSIPPANY","LIVINGSTON"].map(async location => {
    try {
      const snapshot = await getCalendarSnapshot(location,date);
      const complete = ["employee","client"].every(kind => snapshot?.people.some(person=>person.kind===kind));
      console.log("SOS readiness",location,complete ? "connected" : "incomplete");
    } catch {
      console.log("SOS readiness",location,"unavailable");
    }
  }));
}
void verifyConnections();
