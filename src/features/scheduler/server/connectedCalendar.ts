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
  active?: boolean;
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
      !["employee","client"].every(kind=>data.people.some(p=>p.kind===kind)) ||
      new Set(data.people.map((p) => p.kind + p.id)).size !==
        data.people.length ||
      data.events.some(
        (e) =>
          !["employee", "client"].includes(e.kind) ||
          !e.requestType ||
          (e.personId &&
            !data.people.some(
              (p) => p.id === e.personId && p.kind === e.kind,
            )) ||
          ((e.startTime || e.endTime) && !hasRange(e)),
      ) ||
      typeof data.holiday !== "boolean" ||
      data.people.some(
        (p) =>
          typeof p.id !== "string" ||
          !p.id ||
          (p.active !== undefined && typeof p.active !== "boolean") ||
          [p.startDate, p.endDate].some(
            (d) =>
              d != null &&
              (!/^\d{4}-\d{2}-\d{2}$/.test(d) ||
                new Date(d).toISOString().slice(0, 10) !== d),
          ) ||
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
    const eligible =
      person.active !== false &&
      !snapshot.holiday &&
      !person.onHold &&
      (!person.startDate || person.startDate <= date) &&
      (!person.endDate || person.endDate >= date);
    let ranges = eligible
      ? person.ranges.map(({ startTime, endTime }) => ({ startTime, endTime }))
      : [];
    const events = snapshot.events.filter(
      (e) =>
        e.kind === kind &&
        (e.personId
          ? e.personId === person.id
          : !!e.name &&
            normalize(e.name) ===
              normalize(person.firstName + " " + person.lastName)),
    );
    if (eligible) {
      const changes = events.filter(
        (e) => normalize(e.requestType) === "schedulechange",
      );
      const additions = ["in", "callin", "calledin", "additionalavailability"];
      const wholeDay = [
        "out",
        "calledout",
        "sickleave",
        "pto",
        "nonptoout",
        "vacation",
        "callout",
      ];
      if (changes.length)
        ranges = changes
          .filter((event): event is CalendarEvent & CalendarRange =>
            hasRange(event),
          )
          .map(({ startTime, endTime }) => ({ startTime, endTime }));
      for (const event of events) {
        if (additions.includes(normalize(event.requestType)) && hasRange(event))
          ranges.push({ startTime: event.startTime, endTime: event.endTime });
      }
      // Combine adjacent availability before subtracting exact absences.
      ranges = ranges
        .sort((a, b) => a.startTime.localeCompare(b.startTime))
        .reduce<CalendarRange[]>((out, r) => {
          const prev = out[out.length - 1];
          if (!prev || prev.endTime < r.startTime) out.push({ ...r });
          else if (r.endTime > prev.endTime) prev.endTime = r.endTime;
          return out;
        }, []);
      for (const event of events) {
        const type = normalize(event.requestType);
        if (type === "other") continue;
        if (!hasRange(event)) {
          if (!wholeDay.includes(type))
            warnings.push(
              profile.fullName +
                " · " +
                event.requestType +
                " needs exact times in the calendar. Review before scheduling.",
            );
          if (!additions.includes(type)) ranges = [];
          continue;
        }
        if (type === "schedulechange" || additions.includes(type)) continue;
        ranges = ranges.flatMap((r) => {
          if (event.endTime <= r.startTime || event.startTime >= r.endTime)
            return [r];
          const parts = [];
          if (event.startTime > r.startTime)
            parts.push({ ...r, endTime: event.startTime });
          if (event.endTime < r.endTime)
            parts.push({ ...r, startTime: event.endTime });
          return parts;
        });
      }
    }
    const slots = ranges.flatMap((r) =>
      getSlotsInsideTimeRange(r.startTime, r.endTime),
    );
    const partial: string[] = [];
    for (const range of ranges) {
      let cursor = range.startTime;
      for (const t of getSlotsInsideTimeRange(range.startTime, range.endTime)) {
        if (cursor < t) partial.push(cursor + "–" + t);
        cursor = getEndTimeForSlot(t);
      }
      if (cursor < range.endTime) partial.push(cursor + "–" + range.endTime);
    }
    if (partial.length)
      warnings.push(
        profile.fullName +
          " · partial grid slots: " +
          partial.join(", ") +
          (kind === "client"
            ? ". Arrange coverage for these minutes."
            : ". Only complete blocks can be assigned."),
      );
    return {
      ...profile,
      calendarEligible: eligible,
      calendarRanges: ranges,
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
      !snapshot.holiday &&
      p.active !== false &&
      !p.onHold &&
      (p.ranges.length ||
        snapshot.events.some((e) => e.kind === kind && e.personId === p.id)) &&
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
