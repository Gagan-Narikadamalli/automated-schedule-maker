const assert = require("node:assert/strict");
const db = require("mongoose");
const leases = { updateOne: async () => {}, deleteOne: async () => {} };
global.mongooseCache = {
  connection: {
    connection: {
      db: { collection: () => leases },
      transaction: async (fn) => fn({}),
    },
  },
};
const auth = require.resolve("../src/lib/api/auth.ts");
require.cache[auth] = {
  loaded: true,
  exports: {
    requireApiSession: async () => ({ session: { userId: "test" } }),
    sessionHasAnyRole: () => true,
    sessionCanAccessLocation: () => true,
  },
};
const { PUT } = require("../src/app/api/attendance-overrides/route.ts");
const writes = [];
for (const [key, m] of Object.entries(db.models)) {
  m.find = () => ({
    select() {
      return this;
    },
    lean: async () => [{ _id: "test" }],
  });
  for (const fn of ["deleteMany", "create", "insertMany"])
    m[fn] = async () => {
      writes.push(key);
    };
}
(async () => {
  for (const locationId of ["PARSIPPANY", "LIVINGSTON"])
    for (const personType of ["staff", "client"]) {
      const r = await PUT(
        new Request("http://test/", {
          method: "PUT",
          body: JSON.stringify({
            locationId,
            date: "2026-12-29",
            personType,
            overrides: [
              {
                personType,
                personId: "test",
                mode: "OUT",
                startTime: "09:45",
                endTime: "10:15",
              },
            ],
          }),
        }),
      );
      const result = await r.json();
      assert.equal(r.status, 200, result.error);
      assert.equal(result.repaired, false);
      assert.equal(result.clearedAssignmentCount, 0);
      assert(!writes.includes("ScheduleAssignment"));
      console.log(locationId, personType, "override only passed");
    }
})();
