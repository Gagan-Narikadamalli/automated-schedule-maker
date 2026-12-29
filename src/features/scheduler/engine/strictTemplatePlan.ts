import { pinWorkbookTemplates } from "./pinWorkbookTemplates";
import { coverageThenBreaks } from "./coverageThenBreaks";
import type { SchedulerInput } from "./types";
import type { PostCoverageBreakRules } from "./placeStaffBreaks";

/** Lock validated workbook coverage only during optimization, then persist it
 * as ordinary AUTO assignments so future call-outs and repair can move it. */
export function planStrictTemplateDay(input: SchedulerInput, settings: PostCoverageBreakRules) {
  const pinning = pinWorkbookTemplates(input);
  const pins = pinning.pinned.filter(a=>a.assignmentType==="CLIENT_1_TO_1");
  const ids = new Set(pins.map(a=>a.id));
  const plan = coverageThenBreaks({
    ...input,
    rules:{...input.rules,preserveManualOverrides:true},
    existingAssignments:[...input.existingAssignments,...pins],
  },settings);
  const assignments = plan.breakPlan.assignments.map(a=>ids.has(a.id)?{...a,source:"AUTO" as const,locked:false}:a);
  return {...plan,breakPlan:{...plan.breakPlan,assignments},pinning,strategies:[]};
}
