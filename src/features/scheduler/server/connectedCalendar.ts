import {
  getSlotsInsideTimeRange,
  getEndTimeForSlot,
  getDayKeys,
} from "../engine/dateUtils";

export type CalendarRange = { startTime: string; endTime: string };
export type CalendarPerson = {
  id: string;
  kind: "employee" | "client";
  firstName: string;
  lastName: string;
  category?: string;
  onHold: boolean;
  startDate?: string | null;
  endDate?: string | null;
  ranges: CalendarRange[];
};
export type CalendarEvent = {
  id: string;
  kind: "employee" | "client";
  personId?: string | null;
  name?: string;
  requestType: string;
  startTime?: string | null;
  endTime?: string | null;
};
export type CalendarSnapshot = {
  version: 1;
  location: string;
  date: string;
  people: CalendarPerson[];
  events: CalendarEvent[];
  holiday: boolean;
};
type Profile = Record<string, any>;
const normalize = (v: unknown) =>
  String(v ?? "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
const clock = /^([01]\d|2[0-3]):[0-5]\d$/;
const hasRange = (x: {
  startTime?: string | null;
  endTime?: string | null;
}): x is CalendarRange =>
  typeof x.startTime === "string" &&
  clock.test(x.startTime) &&
  typeof x.endTime === "string" &&
  clock.test(x.endTime) &&
  x.startTime < x.endTime;
export class CalendarConnectionError extends Error {}
export async function getCalendarSnapshot(
  location: string,
  date: string,
): Promise<CalendarSnapshot | null> {
  const prefix =
    location === "LIVINGSTON"
      ? "LIVINGSTON"
      : location === "PARSIPPANY"
        ? "SOS"
        : null;
  if (!prefix) throw new CalendarConnectionError("Unknown clinic.");
  const origin =
    process.env[prefix + "_CALENDAR_API_URL"]?.trim() ||
    (prefix === "SOS"
      ? "https://sos-call-out-calendar.vercel.app"
      : "https://sos-livingston-call-out-calendar.vercel.app");
  const token = process.env[prefix + "_CALENDAR_API_TOKEN"]?.trim();

  if (!origin || !token)
    throw new CalendarConnectionError("Calendar connection is incomplete.");
  try {
    const url = new URL("/api/scheduler-availability", origin);
    if (url.protocol !== "https:") throw new Error("Invalid calendar origin");
    url.searchParams.set("date", date);
    const res = await fetch(url, {
      headers: { Authorization: "Bearer " + token, Accept: "application/json" },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error("Calendar request not successful");
    const data = (await res.json()) as CalendarSnapshot;
    if (
      data.version !== 1 ||
      data.location !== location ||
      data.date !== date ||
      !Array.isArray(data.people) ||
      !Array.isArray(data.events) ||
      !data.people.length ||
      new Set(data.people.map((p) => p.kind + p.id)).size !==
        data.people.length ||
      data.events.some(
        (e) => !e.requestType || ((e.startTime || e.endTime) && !hasRange(e)),
      ) ||
      typeof data.holiday !== "boolean" ||
      data.people.some(
        (p) =>
          !p.id ||
          typeof p.onHold !== "boolean" ||
          !p.firstName?.trim() ||
          !["employee", "client"].includes(p.kind) ||
          !Array.isArray(p.ranges) ||
          p.ranges.some((r) => !hasRange(r)),
      )
    )
      throw new Error("Incorrect calendar response");
    return data;
  } catch {
    throw new CalendarConnectionError(
      "Live calendar unavailable; existing schedule was not regenerated. Try refreshing.",
    );
  }
}

export function calendarProfileOverlay(
  snapshot: CalendarSnapshot,
  profiles: Profile[],
  kind: CalendarPerson["kind"],
) {
  const people = snapshot.people.filter((p) => p.kind === kind);
  const date = snapshot.date;
  const day = getDayKeys(date)[0];
  const warnings: string[] = snapshot.events
    .filter((e) => e.kind === kind && !e.personId && !e.name)
    .map(
      (e) =>
        "Review " +
        kind +
        " " +
        e.id +
        " in the calendar. Unresolved events need a matching scheduler profile.",
    );
  const mapped = new Set<string>();
  const profileRows: Profile[] = profiles.map((profile): Profile => {
    const candidates = people.filter((p) =>
      profile.calendarSourceId
        ? String(profile.calendarSourceId) === p.id
        : false,
    );
    if (candidates.length > 1)
      throw new CalendarConnectionError(
        "Duplicate calendar identity; link the correct scheduler profile.",
      );
    const person = candidates[0];
    if (!person) {
      return {
        ...profile,
        [kind === "employee" ? "shiftPatterns" : "attendancePatterns"]: [],
      };
    }
    if (mapped.has(person.id))
      throw new CalendarConnectionError(
        "Multiple scheduler profiles match one calendar row.",
      );
    mapped.add(person.id);
    let slots =
      snapshot.holiday ||
      person.onHold ||
      (person.startDate && person.startDate > date) ||
      (person.endDate && person.endDate < date)
        ? []
        : [
            ...new Set(
              person.ranges.flatMap((r) =>
                getSlotsInsideTimeRange(r.startTime, r.endTime),
              ),
            ),
          ];
    const events = snapshot.events.filter(
      (e) =>
        e.kind === kind &&
        (e.personId
          ? e.personId === person.id
          : !!e.name &&
            normalize(e.name) ===
              normalize(person.firstName + " " + person.lastName)),
    );
    if (
      !person.onHold &&
      !snapshot.holiday &&
      (!person.startDate || person.startDate <= date) &&
      (!person.endDate || person.endDate >= date)
    ) {
      // Apply additions before removals. Absence wins if calendar requests conflict.
      for (const event of events.filter((e) =>
        ["in", "callin", "calledin", "additionalavailability"].includes(
          normalize(e.requestType),
        ),
      )) {
        if (!hasRange(event)) {
          warnings.push("A call-in requires exact start and end times.");
          continue;
        }
        slots = [
          ...new Set([
            ...slots,
            ...getSlotsInsideTimeRange(event.startTime, event.endTime),
          ]),
        ];
      }
      for (const event of events
        .filter(
          (e) =>
            !["in", "callin", "calledin", "additionalavailability"].includes(
              normalize(e.requestType),
            ),
        )
        .sort(
          (a, b) =>
            Number(normalize(b.requestType) === "schedulechange") -
            Number(normalize(a.requestType) === "schedulechange"),
        )) {
        const type = normalize(event.requestType);
        if (
          [
            "out",
            "calledout",
            "sickleave",
            "pto",
            "nonptoout",
            "vacation",
            "callout",
          ].includes(type) &&
          !hasRange(event)
        ) {
          slots = [];
          continue;
        }
        if (
          ![
            "out",
            "calledout",
            "sickleave",
            "pto",
            "nonptoout",
            "vacation",
            "callout",
            "12daypto",
            "appointment",
            "leavingearly",
            "cominglate",
            "schedulechange",
          ].includes(type)
        )
          continue;
        if (!hasRange(event)) {
          warnings.push(
            "An attendance change needs an exact time range; affected profile excluded for safety.",
          );
          slots = [];
          continue;
        }
        if (type === "schedulechange") {
          slots = getSlotsInsideTimeRange(event.startTime, event.endTime);
          continue;
        }
        slots = slots.filter(
          (t) => !(t < event.endTime && getEndTimeForSlot(t) > event.startTime),
        );
      }
    }
    if (
      person.ranges.some(
        (r) =>
          (r.startTime.slice(3) !== "00" && r.startTime.slice(3) !== "30") ||
          (r.endTime.slice(3) !== "00" && r.endTime.slice(3) !== "30"),
      ) ||
      events.some(
        (e) =>
          hasRange(e) &&
          (!["00", "30"].includes(e.startTime.slice(3)) ||
            !["00", "30"].includes(e.endTime.slice(3))),
      )
    )
      warnings.push(
        profile.fullName +
          " has partial grid slots (" +
          [...person.ranges, ...events.filter(hasRange)]
            .map((r) => r.startTime + "–" + r.endTime)
            .join(", ") +
          "). Check coverage outside complete 30-minute blocks.",
      );
    return {
      ...profile,
      calendarEligible: !snapshot.holiday && !person.onHold,
      startDate: person.startDate || "1900-01-01",
      endDate: person.endDate ?? null,
      [kind === "employee" ? "shiftPatterns" : "attendancePatterns"]: slots
        .sort()
        .map((startTime) => ({
          name: "Connected calendar",
          days: [day],
          startTime,
          endTime: getEndTimeForSlot(startTime),
        })),
    };
  });
  const unmatched = people.filter(
    (p) =>
      !mapped.has(p.id) &&
      !p.onHold &&
      p.ranges.length &&
      (!p.startDate || p.startDate <= date) &&
      (!p.endDate || p.endDate >= date),
  );
  if (unmatched.length)
    warnings.push(
      unmatched.length +
        " active calendar " +
        kind +
        " row(s) need a matching scheduler profile.",
    );
  return { profiles: profileRows, warnings };
}
