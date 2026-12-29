import assert from "node:assert/strict";
import {
  calendarProfileOverlay,
  getCalendarSnapshot,
  type CalendarSnapshot,
} from "../src/features/scheduler/server/connectedCalendar";
import { applyAttendanceWindow } from "../src/features/scheduler/engine/attendanceWindows";
import { selectThirtyMinuteNapSlots } from "../src/features/scheduler/engine/napWindowPlacement";
const snapshot: CalendarSnapshot = {
  version: 1,
  location: "PARSIPPANY",
  date: "2026-10-08",
  holiday: false,
  people: [
    {
      id: "1",
      kind: "employee",
      firstName: "Test",
      lastName: "Employee",
      onHold: false,
      ranges: [{ startTime: "09:15", endTime: "12:00" }],
    },
  ],
  events: [
    {
      id: "one",
      kind: "employee",
      name: "Test Employee",
      requestType: "Out",
      startTime: "10:15",
      endTime: "10:45",
    },
  ],
};
const original = {
  fullName: "Test Employee",
  calendarSourceId: "1",
  shiftPatterns: [{ name: "manual" }],
  color: "#fff",
};
const overlay = calendarProfileOverlay(snapshot, [original], "employee");
assert.deepEqual(
  overlay.profiles[0].shiftPatterns.map(
    (r: { startTime: string }) => r.startTime,
  ),
  ["09:30", "11:00", "11:30"],
);
assert.equal(overlay.profiles[0].color, "#fff");
assert.equal(original.shiftPatterns[0].name, "manual");
assert(overlay.warnings.some((w) => w.includes("partial grid")));
assert.deepEqual(
  calendarProfileOverlay({ ...snapshot, holiday: true }, [original], "employee")
    .profiles[0].shiftPatterns,
  [],
);
assert.deepEqual(
  applyAttendanceWindow(["10:00", "10:30", "11:00"], {
    mode: "OUT",
    startTime: "10:15",
    endTime: "10:45",
  }),
  ["11:00"],
);
assert.deepEqual(
  selectThirtyMinuteNapSlots(["12:00", "12:30", "13:00", "13:30"], 30, [
    {
      role: "BT",
      availableSlots: ["12:00", "12:30", "13:00"],
      hardRestricted: false,
    },
  ]),
  ["12:00"],
);
async function testConnection() {
  const originalFetch = globalThis.fetch;
  const complete = {
    ...snapshot,
    people: [
      ...snapshot.people,
      { ...snapshot.people[0], kind: "client", firstName: "Client" },
    ],
  };
  const previousUrl = process.env.SOS_CALENDAR_API_URL,
    previousToken = process.env.SOS_CALENDAR_API_TOKEN;
  process.env.SOS_CALENDAR_API_URL = "https://calendar.example";
  process.env.SOS_CALENDAR_API_TOKEN = "synthetic-test-token";
  try {
    globalThis.fetch = async (url, init) => {
      assert.equal(
        String(url),
        "https://calendar.example/api/scheduler-availability?date=2026-10-08",
      );
      assert.equal(
        (init?.headers as Record<string, string>).Authorization,
        "Bearer synthetic-test-token",
      );
      assert.equal(init?.redirect, "error");
      return Response.json(complete);
    };
    assert.deepEqual(
      await getCalendarSnapshot("PARSIPPANY", snapshot.date),
      complete,
    );
    globalThis.fetch = async () => Response.json(snapshot);
    await assert.rejects(
      () => getCalendarSnapshot("PARSIPPANY", snapshot.date),
      /Live calendar unavailable/,
    );
    globalThis.fetch = async () =>
      Response.json({ ...complete, location: "LIVINGSTON" });
    await assert.rejects(
      () => getCalendarSnapshot("PARSIPPANY", snapshot.date),
      /Live calendar unavailable/,
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (previousUrl === undefined) delete process.env.SOS_CALENDAR_API_URL;
    else process.env.SOS_CALENDAR_API_URL = previousUrl;
    if (previousToken === undefined) delete process.env.SOS_CALENDAR_API_TOKEN;
    else process.env.SOS_CALENDAR_API_TOKEN = previousToken;
  }
}
testConnection().then(() =>
  console.log(
    "Connected calendar isolation, matching, partial-time and fail-closed checks passed.",
  ),
);
for (const location of ["PARSIPPANY", "LIVINGSTON"])
  for (const kind of ["client", "employee"] as const) {
    const entry = {
      ...snapshot.people[0],
      kind,
      ranges: [{ startTime: "09:00", endTime: "10:00" }],
    };
    const event = {
      ...snapshot.events[0],
      kind,
      personId: entry.id,
      startTime: null,
      endTime: null,
    };
    const day = { ...snapshot, location, people: [entry], events: [] };
    const count = (s: CalendarSnapshot) =>
      calendarProfileOverlay(s, [original], kind).profiles[0][
        kind === "client" ? "attendancePatterns" : "shiftPatterns"
      ].length;
    for (const change of [
      { onHold: true },
      { startDate: "2026-10-09" },
      { endDate: "2026-10-07" },
      { ranges: [] },
    ]) {
      assert.equal(count({ ...day, people: [{ ...entry, ...change }] }), 0);
      assert.equal(count(day), 2);
    }
    assert.equal(count({ ...day, holiday: true }), 0);
    assert.equal(count({ ...day, events: [event] }), 0);
    assert.equal(
      count({
        ...day,
        events: [{ ...event, startTime: "09:15", endTime: "09:30" }],
      }),
      1,
    );
    assert.equal(count(day), 2);
    assert.equal(
      count({
        ...day,
        people: [
          { ...entry, ranges: [{ startTime: "08:15", endTime: "16:45" }] },
        ],
      }),
      16,
    );
    assert.equal(count({ ...day, people: [{ ...entry, id: "another" }] }), 0);
    assert.equal(
      applyAttendanceWindow(["09:00"], {
        mode: "IN",
        startTime: "10:00",
        endTime: "10:30",
      }).includes("10:00"),
      true,
    );
  }

for (const location of ["PARSIPPANY", "LIVINGSTON"]) {
  const day = { ...snapshot, location };
  const employee = day.people[0];
  const result = calendarProfileOverlay(day, [original], "employee");
  assert.deepEqual(result.profiles[0].calendarRanges, [
    { startTime: "09:15", endTime: "10:15" },
    { startTime: "10:45", endTime: "12:00" },
  ]);
  assert.match(
    result.warnings.join(" "),
    /09:15–09:30, 10:00–10:15, 10:45–11:00/,
  );
  const inactive = calendarProfileOverlay(
    { ...day, people: [{ ...employee, active: false }] },
    [original],
    "employee",
  );
  assert.equal(inactive.profiles[0].calendarEligible, false);
  const joined = calendarProfileOverlay(
    {
      ...day,
      events: [
        {
          ...day.events[0],
          personId: "1",
          requestType: "In",
          startTime: "09:00",
          endTime: "09:15",
        },
      ],
    },
    [original],
    "employee",
  );
  assert.equal(joined.profiles[0].shiftPatterns[0].startTime, "09:00");
  assert.equal(joined.warnings.length, 0);
}
