import { Staff } from "@/models/Staff";
import { Client } from "@/models/Client";
import type { CalendarSnapshot, CalendarPerson } from "./connectedCalendar";
const key = (s: string) =>
  s.trim().normalize("NFKC").replace(/\s+/g, " ").toLowerCase();
export type Review = {
  kind: string;
  id: string;
  name: string;
  options: { id: string; name: string }[];
};
export function sourceRole(p: CalendarPerson) {
  const c = p.category?.toLowerCase() || "";
  return c.includes("director")
    ? "DIRECTOR"
    : c.includes("manager") || c.includes("hr")
      ? "OFFICE_MANAGER"
      : c.includes("bcba")
        ? "BCBA"
        : c.includes("intern")
          ? "INTERN"
          : c.includes("rbt")
            ? "RBT"
            : c.includes("bt") || c.includes("technician")
              ? "BT"
              : "OTHER";
}
export async function syncProfiles(
  locationId: string,
  snapshot: CalendarSnapshot,
  choice?: { id: string; kind: string; target: string },
) {
  const review: Review[] = [];
  for (const kind of ["employee", "client"] as const) {
    const model = kind === "employee" ? Staff : Client;
    const people = snapshot.people.filter((p) => p.kind === kind);
    const rows = (await model
      .find({ locationId })
      .select("fullName displayCode calendarSourceId")
      .lean()) as unknown as {
      _id: string;
      fullName: string;
      displayCode?: string;
      calendarSourceId?: string;
    }[];
    const options = rows
      .filter((r) => !r.calendarSourceId)
      .map((r) => ({ id: String(r._id), name: r.fullName }));
    const ops = [];
    for (const p of people) {
      if (rows.some((r) => r.calendarSourceId === p.id)) continue;
      const name = (p.firstName + " " + (p.lastName || "")).trim();
      const code = p.firstName.slice(0, 2) + (p.lastName || "").slice(0, 2);
      const possible = rows.some(
        (r) =>
          key(r.fullName) === key(name) ||
          key(r.fullName).split(" ")[0] === key(p.firstName) ||
          (!!r.displayCode && key(r.displayCode) === key(code)),
      );
      const ambiguous = people.some(
        (q) =>
          q.id !== p.id && key(q.firstName + " " + q.lastName) === key(name),
      );
      const selected =
        choice?.kind === kind && choice.id === p.id ? choice.target : null;
      if (!selected && (possible || ambiguous)) {
        review.push({ kind, id: p.id, name, options });
        continue;
      }
      if (selected && selected !== "new") {
        if (!options.some((o) => o.id === selected))
          throw Error("Unavailable profile");
        const result = await model.updateOne(
          { locationId, _id: selected, calendarSourceId: null },
          { $set: { calendarSourceId: p.id } },
        );
        if (!result.modifiedCount) throw Error("Profile changed");
        continue;
      }
      const fields =
        kind === "employee"
          ? {
              role: sourceRole(p),
              employeeType: "FULL_TIME",
              shiftPatterns: [],
            }
          : {
              displayCode: code + "-" + p.id,
              serviceSetting: /home/i.test(p.category || "")
                ? "IN_HOME"
                : "IN_CENTER",
              attendancePatterns: [],
            };
      const filter = { locationId, calendarSourceId: p.id };
      ops.push({
        updateOne: {
          filter,
          update: {
            $setOnInsert: {
              ...filter,
              active: true,
              fullName: name,
              startDate: new Date(p.startDate || "1900-01-01"),
              ...fields,
            },
          },
          upsert: true,
        },
      });
    }
    if (ops.length) {
      await model.collection.createIndex(
        { locationId: 1, calendarSourceId: 1 },
        {
          unique: true,
          partialFilterExpression: { calendarSourceId: { $type: "string" } },
        },
      );
      await model.bulkWrite(ops);
    }
  }
  return review;
}
