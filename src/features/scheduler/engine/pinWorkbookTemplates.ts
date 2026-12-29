import { canAssignStaffToClient } from "./constraints";
import type { SchedulerAssignment, SchedulerInput } from "./types";

export type TemplatePinRejection = {
  staffId: string;
  clientId?: string;
  startTime: string;
  reason: string;
};

export function pinWorkbookTemplates(input: SchedulerInput): {
  pinned: SchedulerAssignment[];
  rejected: TemplatePinRejection[];
  primaryCount: number;
  secondaryCount: number;
} {
  const staff = new Map(input.staff.map(item => [item.id, item]));
  const clients = new Map(input.clients.map(item => [item.id, item]));
  const calledOut = new Set(input.callOutStaffIds);
  const pinned: SchedulerAssignment[] = [];
  const rejected: TemplatePinRejection[] = [];
  const protectedRows = input.existingAssignments.filter(a=>a.locked || a.source==="MANUAL" || a.assignmentType==="SPEECH" || a.assignmentType==="UNAVAILABLE");
  const staffSlots = new Set(protectedRows.map(a=>a.staffId+"|"+a.startTime));
  const clientSlots = new Set(protectedRows.filter(a=>a.assignmentType==="CLIENT_1_TO_1").map(a=>a.clientId+"|"+a.startTime));
  const staffWithBreak = new Set(protectedRows.filter(a=>a.assignmentType.startsWith("BREAK")).map(a=>a.staffId));
  let primaryCount = 0;
  let secondaryCount = 0;
  // The references are already provided in layer order by the database
  // builder: first exact-date workbook, then previous-week workbook.
  // Keep that order across the whole day, not merely within each time slot.
  const references = input.referenceAssignments.filter(item =>
    item.source === "TEMPLATE" &&
    (item.note?.startsWith("Priority 1 saved workbook template:") ||
     item.note?.startsWith("Priority 2 saved workbook template:"))
  );

  for (const reference of references.sort((a,b)=>Number(a.note?.startsWith("Priority 2"))-Number(b.note?.startsWith("Priority 2"))||a.startTime.localeCompare(b.startTime))) {
    const member = staff.get(reference.staffId);
    const client = reference.clientId ? clients.get(reference.clientId) : null;
    const isBreak = ["BREAK", "BREAK_NAP", "BREAK_SPEECH"].includes(reference.assignmentType);
    const secondary = reference.note?.startsWith("Priority 2") ?? false;
    const staffKey = reference.staffId + "|" + reference.startTime;
    const clientKey = reference.clientId + "|" + reference.startTime;
    let reason = "";
    if (!member || !member.availableSlots.includes(reference.startTime) || calledOut.has(reference.staffId)) {
      reason = "Staff is unavailable for this workbook block";
    } else if (isBreak && staffWithBreak.has(reference.staffId)) {
      reason = "Staff already has a higher-priority workbook break";
    } else if (secondary && isBreak) {
      reason = "Secondary workbook breaks cannot displace or duplicate primary-week coverage";
    } else if (staffSlots.has(staffKey)) {
      reason = "A higher-priority workbook block already occupies this staff/time cell";
    } else if (reference.assignmentType === "CLIENT_1_TO_1") {
      if (!client || !client.requiredSlots.includes(reference.startTime)) {
        reason = "Client is absent or outside required service time";
      } else if (clientSlots.has(clientKey)) {
        reason = "A higher-priority workbook block already covers this client/time cell";
      } else if (client.staffRelationships[reference.staffId] === "HARD_RESTRICTION") {
        reason = "Hard staff/client restriction";
      } else if (member.serviceSetting && client.serviceSetting &&
        member.serviceSetting !== "BOTH" && client.serviceSetting !== "BOTH" &&
        member.serviceSetting !== client.serviceSetting) {
        reason = "Incompatible service setting";
      }
    } else if (!["BREAK", "BREAK_NAP", "BREAK_SPEECH"].includes(reference.assignmentType)) {
      reason = "Unsupported workbook block type";
    }
    if (!reason && reference.assignmentType === "CLIENT_1_TO_1" && member && client) {
      const result = canAssignStaffToClient({staffMember:member,client,startTime:reference.startTime,
        assignments:[...protectedRows,...pinned],callOutStaffIds:calledOut,rules:input.rules});
      if (!result.allowed) reason = result.reason ?? "Scheduling constraint";
    }
    if (reason) {
      rejected.push({staffId:reference.staffId, clientId:reference.clientId,
        startTime:reference.startTime, reason});
      continue;
    }

    pinned.push({
      ...reference,
      id: "pinned-workbook-" + pinned.length,
      locked: true,
      note: reference.note,
      source: "TEMPLATE",
    });
    staffSlots.add(staffKey);
    if (isBreak) staffWithBreak.add(reference.staffId);
    if (reference.assignmentType === "CLIENT_1_TO_1") clientSlots.add(clientKey);
    if (reference.note?.startsWith("Priority 1")) primaryCount++;
    else secondaryCount++;
  }

  return {pinned, rejected, primaryCount, secondaryCount};
}
