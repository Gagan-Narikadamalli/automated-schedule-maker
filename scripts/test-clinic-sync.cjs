delete process.env.SOS_CALENDAR_API_URL;
delete process.env.LIVINGSTON_CALENDAR_API_URL;
const assert = require("node:assert/strict"),
  mongoose = require("mongoose");
global.mongooseCache = { connection: mongoose };
const {
  buildDaySchedulerInput: build,
} = require("../src/features/scheduler/server/buildDaySchedulerInput.ts");
let code,
  absent,
  held,
  holiday,
  broken,
  overrides = [],
  calls = 0,
  manual = false;
const query = (value) => ({
  sort() {
    return this;
  },
  select() {
    return this;
  },
  lean: async () => value,
});
for (const [name, m] of Object.entries(mongoose.models)) {
  m.findOne = () =>
    query(
      name === "Location"
        ? { code, attendanceSource: manual ? "MANUAL" : "CONNECTED" }
        : null,
    );
  m.rows = [];
  m.collection.createIndex = async () => {};
  m.bulkWrite = async (ops) => {
    for (const op of ops)
      m.rows.push({ ...op.updateOne.update.$setOnInsert, _id: name + code });
  };
  m.find = (filter) =>
    query(
      name === "AttendanceOverride"
        ? overrides
        : name === "ScheduleAssignment" && typeof filter.date === "string"
          ? [
              {
                _id: "saved",
                staffId: "Staff" + code,
                clientId: "Client" + code,
                startTime: "09:30",
                assignmentType: "CLIENT_1_TO_1",
                source: "AUTO",
              },
            ]
          : m.rows.filter((r) => r.locationId === filter.locationId),
    );
}
process.env.SOS_CALENDAR_API_TOKEN = "synthetic-p";
process.env.LIVINGSTON_CALENDAR_API_TOKEN = "synthetic-l";
global.fetch = async (url, init) => {
  calls++;
  assert.equal(
    url.hostname,
    code === "PARSIPPANY"
      ? "sos-call-out-calendar.vercel.app"
      : "sos-livingston-call-out-calendar.vercel.app",
  );
  assert.equal(init.cache, "no-store");
  if (broken) return new Response(null, { status: 503 });
  return Response.json({
    version: 1,
    location: code,
    date: url.searchParams.get("date"),
    holiday,
    people: ["employee", "client"].map((kind) => ({
      id: "1",
      kind,
      firstName: kind,
      lastName: "Example",
      category: kind === "employee" ? "BT" : "Client",
      onHold: kind === "employee" && held,
      ranges: [{ startTime: "09:15", endTime: "11:00" }],
    })),
    events: absent
      ? [
          {
            kind: absent,
            id: "out",
            personId: "1",
            requestType: "Out",
            startTime: "09:45",
            endTime: "10:15",
          },
        ]
      : [],
  });
};
(async () => {
  for (code of ["PARSIPPANY", "LIVINGSTON"]) {
    const run = () => build(code, "2026-12-29", false, true);
    holiday = held = broken = false;
    absent = null;
    overrides = [];
    manual = false;
    let day = await run();
    assert.equal(day.staff[0].id, "Staff" + code);
    assert.equal(day.clients[0].id, "Client" + code);
    assert.deepEqual(day.staff[0].availableSlots, ["09:30", "10:00", "10:30"]);
    absent = "client";
    assert.deepEqual((await run()).clients[0].requiredSlots, ["10:30"]);
    absent = "employee";
    assert.deepEqual((await run()).staff[0].availableSlots, ["10:30"]);
    absent = null;
    assert.equal((await run()).staff[0].availableSlots.length, 3);
    held = true;
    day = await run();
    assert.equal(day.staff.length, 0);
    assert.equal(day.input.existingAssignments[0].id, "saved");
    held = false;
    holiday = true;
    assert.equal((await run()).clients.length, 0);
    holiday = false;
    overrides = [
      {
        personId: "Staff" + code,
        personType: "staff",
        mode: "OUT",
        startTime: "09:30",
        endTime: "10:00",
      },
    ];
    assert.deepEqual((await run()).staff[0].availableSlots, ["10:00", "10:30"]);
    overrides = [
      {
        personId: "Client" + code,
        personType: "client",
        mode: "OUT",
        startTime: "09:45",
        endTime: "10:15",
      },
    ];
    day = await build(code, "2026-12-29", true);
    assert.deepEqual(day.clients[0].requiredSlots, ["10:30"]);
    assert.equal(
      day.calendarByProfile["client:Client" + code].status,
      "09:15–11:00",
    );
    assert.equal(
      day.calendarByProfile["employee:Staff" + code].status,
      "09:15–11:00",
    );
    assert.equal(
      mongoose.models.Staff.rows.filter((r) => r.locationId === code).length,
      1,
    );
    assert.equal(
      mongoose.models.Client.rows.filter((r) => r.locationId === code).length,
      1,
    );
    broken = true;
    await assert.rejects(run, /Live calendar unavailable/);
    manual = true;
    await run();
    assert.equal(calls, 9);
    calls = 0;
    console.log(code, "shared input integration passed");
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
