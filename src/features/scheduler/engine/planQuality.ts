import type { SchedulerInput, SchedulerAssignment } from "./types";
import type { PostCoverageBreakRules } from "./placeStaffBreaks";
import { validateFinalPlan } from "./validateFinalPlan";

export function planQuality(
  input: SchedulerInput,
  rows: SchedulerAssignment[],
  settings: PostCoverageBreakRules,
) {
  const clients = new Map(input.clients.map((c) => [c.id, c]));
  const staff = new Map(input.staff.map((s) => [s.id, s]));
  const occupied = new Set(rows.map((a) => a.staffId + "|" + a.startTime));
  const loads = new Map<string, number>();
  const last = new Map<string, { staff: string; time: number; run: number }>();
  const roles = [0, 0, 0, 0, 0, 0];
  let continuity = 0,
    preference = 0,
    idle = 0;
  for (const a of [...rows].sort((a, b) =>
    a.startTime.localeCompare(b.startTime),
  )) {
    if (a.assignmentType !== "CLIENT_1_TO_1" || !a.clientId) continue;
    const member = staff.get(a.staffId),
      client = clients.get(a.clientId);
    if (!member || !client) continue;
    roles[
      {
        DIRECTOR: 0,
        OTHER: 1,
        BCBA: 2,
        OFFICE_MANAGER: 3,
        INTERN: 4,
        BT: 5,
        RBT: 5,
      }[member.role]
    ]++;
    const minute =
      Number(a.startTime.slice(0, 2)) * 60 + Number(a.startTime.slice(3));
    const prev = last.get(a.clientId);
    const run =
      prev?.staff === a.staffId &&
      minute - prev.time === settings.slotLengthMinutes
        ? prev.run + 1
        : 1;
    continuity += run;
    last.set(a.clientId, { staff: a.staffId, time: minute, run });
    if (client.staffRelationships[a.staffId] === "PREFERRED") preference++;
    if (
      input.rules.preferSameTeam &&
      client.teamId &&
      (member.teamIds?.includes(client.teamId) ||
        member.teamId === client.teamId)
    )
      preference++;
    loads.set(a.staffId, (loads.get(a.staffId) ?? 0) + 1);
  }
  let imbalance = 0;
  for (const s of input.staff) {
    const times = [...s.availableSlots].sort();
    const busy = times.map((t) => occupied.has(s.id + "|" + t));
    const end = busy.lastIndexOf(true);
    if (end >= 0)
      idle += busy.slice(busy.indexOf(true), end).filter((x) => !x).length;
    imbalance += (loads.get(s.id) ?? 0) ** 2 / Math.max(1, times.length);
  }
  return {
    violations: validateFinalPlan(input, rows, settings),
    roles: roles.slice(0, 5),
    continuity,
    idle,
    preference,
    imbalance,
  };
}

type Candidate = ReturnType<typeof planQuality> & {
  gaps: number;
  missed: number;
  handoffs: number;
};
export function compareQuality(a: Candidate, b: Candidate) {
  const rank = (c: Candidate) => [
    c.violations.length,
    c.gaps,
    c.missed,
    ...c.roles,
    c.handoffs,
    -c.continuity,
    c.idle,
    -c.preference,
    c.imbalance,
  ];
  const left = rank(a),
    right = rank(b);
  for (let i = 0; i < left.length; i++)
    if (left[i] !== right[i]) return left[i] - right[i];
  return 0;
}
