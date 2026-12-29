import { ScheduleAssignment } from "@/models/ScheduleAssignment";

type ReplacementAssignment = Record<string, any>;

type ReplaceableFilter = Record<string, unknown>;

function assignmentKey(staffId: unknown, startTime: unknown): string {
  return `${String(staffId)}::${String(startTime)}`;
}

export async function persistScheduleReplacementSafely(args: {
  locationId: string;
  date: string;
  replacements: ReplacementAssignment[];
  replaceableFilter: ReplaceableFilter;
  blockEmptyReplacement?: boolean;
}) {
  return ScheduleAssignment.db.transaction(async session => {
  const baseFilter = {
    locationId: args.locationId,
    date: args.date,
    ...args.replaceableFilter,
  };

  const previous = (await ScheduleAssignment.find(baseFilter)
    .session(session)
    .select("_id staffId startTime clientId assignmentType endTime locked note")
    .lean()) as unknown as Array<{
    _id: unknown;
    staffId: unknown;
    startTime: unknown;
    clientId?: unknown;
    assignmentType?: unknown;
    endTime?: unknown;
    locked?: unknown;
    note?: unknown;
  }>;

  if (
    args.blockEmptyReplacement !== false &&
    previous.length > 0 &&
    args.replacements.length === 0
  ) {
    return {
      applied: false,
      blockedEmptyReplacement: true,
      preservedCount: previous.length,
      upsertedCount: 0,
      removedStaleCount: 0,
    };
  }

  const oldByKey = new Map(previous.map(item => [assignmentKey(item.staffId, item.startTime), item]));
  let unchangedCount = 0;
  let changedCount = 0;
  let addedCount = 0;
  for (const item of args.replacements) {
    const prior = oldByKey.get(assignmentKey(item.staffId,item.startTime));
    if (!prior) { addedCount++; continue; }
    const same = String(prior.clientId ?? "") === String(item.clientId ?? "") &&
      String(prior.assignmentType ?? "") === String(item.assignmentType ?? "") &&
      String(prior.endTime ?? "") === String(item.endTime ?? "") &&
      Boolean(prior.locked) === Boolean(item.locked) &&
      String(prior.note ?? "") === String(item.note ?? "");
    if (same) unchangedCount++; else changedCount++;
  }

  if (args.replacements.length > 0) {
    const operations = args.replacements.map((assignment) => ({
      updateOne: {
        filter: {
          locationId: args.locationId,
          date: args.date,
          staffId: assignment.staffId,
          startTime: assignment.startTime,
          ...args.replaceableFilter,
        },
        update: {
          $set: assignment,
        },
        upsert: true,
      },
    }));

    // All writes and stale deletions commit atomically in one transaction.
    await ScheduleAssignment.bulkWrite(operations, { ordered: true, session });
  }

  const replacementKeys = new Set(
    args.replacements.map((assignment) =>
      assignmentKey(assignment.staffId, assignment.startTime)
    )
  );
  const staleIds = previous
    .filter(
      (assignment) =>
        !replacementKeys.has(
          assignmentKey(assignment.staffId, assignment.startTime)
        )
    )
    .map((assignment) => assignment._id);

  if (staleIds.length > 0) {
    await ScheduleAssignment.deleteMany({
      _id: { $in: staleIds },
      locationId: args.locationId,
      date: args.date,
    }, {session});
  }

  return {
    applied: true,
    blockedEmptyReplacement: false,
    preservedCount: previous.length - staleIds.length,
    upsertedCount: args.replacements.length,
    removedStaleCount: staleIds.length,
    unchangedCount,
    changedCount,
    addedCount,
  };
  });
}
