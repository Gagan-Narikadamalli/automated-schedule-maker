import {validateFinalPlan} from "@/features/scheduler/engine/validateFinalPlan";
import { CalendarConnectionError } from "@/features/scheduler/server/connectedCalendar";
import {planStrictTemplateDay} from "@/features/scheduler/engine/strictTemplatePlan";
import {comparePlans, fingerprint, planDetails} from "@/features/ai/calendarPlanner";
import { NextResponse } from "next/server";
import {
  forbiddenResponse,
  requireApiSession,
  sessionCanAccessLocation,
  sessionHasAnyRole,
  SCHEDULE_WRITE_ROLES,
} from "@/lib/api/auth";


import { auditFinalCoverage } from "@/features/scheduler/engine/auditFinalCoverage";
import { getEndTimeForSlot } from "@/features/scheduler/engine/dateUtils";
import { calculateSchedulerReadiness } from "@/features/scheduler/engine/preflight";
import type {
  SchedulerAssignment,
  SchedulerResult,
  SchedulerStaff,
} from "@/features/scheduler/engine/types";
import { applyFixedNapSessions } from "@/features/scheduler/server/applyFixedNapSessions";
import { applyHistoricalTraining } from "@/features/scheduler/server/applyHistoricalTraining";
import { applyLivingstonWorkbookTrial } from "@/features/scheduler/server/applyLivingstonWorkbookTrial";
import { buildDaySchedulerInput } from "@/features/scheduler/server/buildDaySchedulerInput";
import { persistScheduleReplacementSafely } from "@/features/scheduler/server/persistScheduleReplacementSafely";
import {
  AUTO_REPLACEABLE_ASSIGNMENT_FILTER,
  shouldKeepExistingAssignment,
} from "@/features/scheduler/server/schedulePersistencePolicy";
import { syncAutoUnplacedGaps } from "@/features/scheduler/server/syncAutoUnplacedGaps";
import { writeAuditLog } from "@/lib/api/audit";
import { connectToDatabase } from "@/lib/db";
import { pinWorkbookTemplates } from "@/features/scheduler/engine/pinWorkbookTemplates";

type GenerateRequest = {
  assistant?: "preview"|"apply"|"inspect";
  fingerprint?:string;
  compareAlternatives?:boolean;
  locationId?: string;
  date?: string;
};

function buildCoverageByRole(
  assignments: SchedulerAssignment[],
  staff: SchedulerStaff[],
  slotLengthMinutes: number
) {
  const roleByStaffId = new Map(
    staff.map((staffMember) => [staffMember.id, staffMember.role])
  );
  const slotHours = slotLengthMinutes / 60;
  const coverageByRole: Record<string, number> = {};

  for (const assignment of assignments) {
    if (assignment.assignmentType !== "CLIENT_1_TO_1") {
      continue;
    }

    const role = roleByStaffId.get(assignment.staffId) ?? "OTHER";
    coverageByRole[role] = (coverageByRole[role] ?? 0) + slotHours;
  }

  return coverageByRole;
}

function applyFinalBreakMetrics(
  metrics: SchedulerResult["metrics"],
  reservedBreakCount: number,
  slotLengthMinutes: number
): SchedulerResult["metrics"] {
  const breakHoursReserved =
    reservedBreakCount * (slotLengthMinutes / 60);
  const netStaffCoverageHours = Math.max(
    metrics.staffAvailableHours - breakHoursReserved,
    0
  );
  const additionalLaborHoursNeeded = Math.max(
    metrics.requiredClientHours - netStaffCoverageHours,
    0
  );

  return {
    ...metrics,
    breakHoursReserved,
    netStaffCoverageHours,
    additionalLaborHoursNeeded,
  };
}

export async function POST(request: Request) {
  const auth = await requireApiSession();
  if (auth.error) return auth.error;
  if (!sessionHasAnyRole(auth.session, SCHEDULE_WRITE_ROLES)) return forbiddenResponse();
  try {
    const body = (await request.json()) as GenerateRequest;
    if(body.assistant!==undefined && !["preview","apply","inspect"].includes(body.assistant))
      return NextResponse.json({error:"Invalid calendar action."},{status:400});
    const writesEnabled=process.env.SCHEDULER_AI_AUTONOMOUS_WRITES?.trim().toLowerCase()==="true";
    if(body.assistant==="apply"&&!writesEnabled)return forbiddenResponse("Assistant writes are disabled.");
    const locationId = body.locationId?.trim();
    const date = body.date?.trim();

    if (!locationId || !date) {
      return NextResponse.json(
        { error: "locationId and date are required." },
        { status: 400 }
      );
    }

    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date) {
      return NextResponse.json(
        { error: "Date must use YYYY-MM-DD format." },
        { status: 400 }
      );
    }

    if (!sessionCanAccessLocation(auth.session, locationId)) {
      return forbiddenResponse("You do not have access to this location.");
    }

    const dayData = await buildDaySchedulerInput(locationId, date);
    if(dayData.calendarWarnings?.some(w=>w.includes("need a matching scheduler profile")))
      return NextResponse.json({error:"Active calendar rows need matching scheduling profiles before generation. Refresh and review calendar warnings."},{status:409});
    // Apply the selected date's saved nap sessions and attendance changes
    // before calculating capacity or assigning staff. A nap removes that
    // client's 1:1 demand for the nap window, allowing the assigned caregiver
    // to take a break without creating an unnecessary coverage handoff.
    const fixedNapApplication = await applyFixedNapSessions(
      locationId,
      date,
      dayData.input
    );

    const workbookTraining = await applyLivingstonWorkbookTrial(
      locationId,
      fixedNapApplication.input
    );

    const historicalTraining = await applyHistoricalTraining(
      locationId,
      date,
      workbookTraining.input
    );

    const schedulerInput = historicalTraining.input;
    const readiness = calculateSchedulerReadiness(
      schedulerInput,
      dayData.extendedRules
    );

    // Fresh generation starts from validated workbook references, not hard-pinned
    // template cells or the previous AUTO result for this date. Repair mode is
    // a separate action and retains the saved schedule.
    const templatePinning = pinWorkbookTemplates(schedulerInput);
    // Valid template cells are advisory references, not locked assignments.
    // The generator may follow them when they produce a coherent schedule,
    // but it must be free to improve fragmented blocks and break placement.
    // Preserve locked/manual/fixed-event cells during a fresh daily rebuild.
    // Unlocked automatic/template/copied work is regenerated from current data.
    const protectedAssignments = schedulerInput.existingAssignments.filter(
      shouldKeepExistingAssignment
    );


    // The planner temporarily restores nap demand to identify the caregiver.
    // A fresh Auto Generate must not treat its own previously saved AUTO
    // assignments as historical preferences. Otherwise running it twice
    // reinforces the old arrangement instead of rebuilding from the selected
    // weekday template and the current attendance/availability.
    // Auto Generate must NEVER learn from the schedule already saved for the
    // target date. Workbook references are independent of existing day cells.
    const existingDayIds = new Set(schedulerInput.existingAssignments.map(item => item.id));
    const acceptedTemplateKeys = new Set(
      templatePinning.pinned.map(reference =>
        `${reference.staffId}|${reference.clientId ?? ""}|${reference.startTime}|${reference.assignmentType}`
      )
    );
    const freshReferences = schedulerInput.referenceAssignments.filter(reference => {
      if (existingDayIds.has(reference.id) || reference.source === "AUTO") {
        return false;
      }
      if (reference.source !== "TEMPLATE") {
        return true;
      }
      const key = `${reference.staffId}|${reference.clientId ?? ""}|${reference.startTime}|${reference.assignmentType}`;
      return acceptedTemplateKeys.has(key);
    });
    const freshInput = {...schedulerInput,referenceAssignments:freshReferences,existingAssignments:protectedAssignments};
    const useAlternatives = body.compareAlternatives===true || body.assistant==="preview" || body.assistant==="apply";
    const {coverageResult,breakPlan,strategies} = useAlternatives
      ? comparePlans(freshInput,dayData.extendedRules,true)
      : planStrictTemplateDay(freshInput,dayData.extendedRules);
    const enrichedAssignments = breakPlan.assignments;
    const planConflicts=validateFinalPlan(schedulerInput,enrichedAssignments,dayData.extendedRules);
    if(planConflicts.length)return NextResponse.json({error:"Schedule not saved: "+planConflicts.join(" ")},{status:409});
    const finalCoverage = auditFinalCoverage(
      schedulerInput.clients,
      enrichedAssignments,
      coverageResult.metrics,
      dayData.extendedRules.slotLengthMinutes,
      coverageResult.uncoveredRequirements
    );
    const metrics = applyFinalBreakMetrics(
      finalCoverage.metrics,
      breakPlan.reservedBreaks.length,
      dayData.extendedRules.slotLengthMinutes
    );
    if(body.assistant){
      const key=fingerprint(schedulerInput,enrichedAssignments);
      if(body.assistant==="apply"){
        if(!body.fingerprint || body.fingerprint!==key)
          return NextResponse.json({error:"The calendar or proposed assignments changed. Generate a new preview before applying."},{status:409});
      }else{
        const inspect=body.assistant==="inspect";
        const rows=inspect?schedulerInput.existingAssignments:enrichedAssignments;
        const before=auditFinalCoverage(schedulerInput.clients,schedulerInput.existingAssignments,
          coverageResult.metrics,dayData.extendedRules.slotLengthMinutes,[]);
        const audit=inspect?before:finalCoverage;
        return NextResponse.json({date,locationId,writesEnabled,fingerprint:inspect?null:key,
          ...planDetails(schedulerInput,rows),strategies:inspect?[]:strategies,
          before:before.metrics.uncoveredClientSlots,
          required:audit.metrics.requiredClientSlots,covered:audit.metrics.coveredClientSlots,
          missing:inspect?[]:breakPlan.unplacedBreakStaffIds.map(id=>schedulerInput.staff.find(p=>p.id===id)?.name||"Staff"),
          gaps:audit.uncoveredRequirements.map(g=>g.startTime+" · "+g.clientCode+" · "+g.reason),
          warnings:inspect?[]:coverageResult.warnings.map(w=>w.message)});
      }
    }
    const initialUncoveredKeys = new Set(
      coverageResult.uncoveredRequirements.map(
        (requirement) =>
          `${requirement.clientId}|${requirement.startTime}`
      )
    );
    const finalOnlyWarnings = finalCoverage.uncoveredRequirements
      .filter(
        (requirement) =>
          !initialUncoveredKeys.has(
            `${requirement.clientId}|${requirement.startTime}`
          )
      )
      .map((requirement) => ({
        code: "NO_ELIGIBLE_STAFF" as const,
        message: `${requirement.clientCode} is uncovered at ${requirement.startTime} in the final schedule after break placement.`,
      }));
    const warnings = [
      ...coverageResult.warnings,
      ...finalOnlyWarnings,
    ];

    await connectToDatabase();

    const autoAssignments = enrichedAssignments.filter(
      (assignment) => assignment.source === "AUTO" && !assignment.locked && !shouldKeepExistingAssignment(assignment)
    );
    const generatedRecords = autoAssignments.map((assignment) => ({
      locationId,
      date,
      startTime: assignment.startTime,
      endTime: getEndTimeForSlot(assignment.startTime),
      staffId: assignment.staffId,
      clientId: assignment.clientId || null,
      assignmentType: assignment.assignmentType,
      source: "AUTO",
      locked: assignment.locked,
      manuallyOverridden: false,
      note: assignment.note || "",
    }));

    const persistence = await persistScheduleReplacementSafely({
      locationId,
      date,
      replacements: generatedRecords,
      replaceableFilter: AUTO_REPLACEABLE_ASSIGNMENT_FILTER,
    });

    if (persistence.blockedEmptyReplacement) {
      return NextResponse.json(
        {
          error:
            "Automatic generation produced no replacement blocks, so the existing saved automatic schedule was preserved instead of being cleared.",
          preservedAssignmentCount: persistence.preservedCount,
        },
        { status: 409 }
      );
    }

    const managerGapCount = await syncAutoUnplacedGaps(
      locationId,
      date,
      finalCoverage.uncoveredRequirements,
      enrichedAssignments
    );

    const completeCoverage = metrics.uncoveredClientSlots === 0;
    const partialBuild = !completeCoverage;
    const coverageByRole = buildCoverageByRole(
      enrichedAssignments,
      schedulerInput.staff,
      dayData.extendedRules.slotLengthMinutes
    );

    await writeAuditLog({
      locationId,
      userId: "scheduler-system",
      action: "GENERATE",
      entityType: "SCHEDULE_DAY",
      entityId: date,
      summary: partialBuild
        ? `Built a partial schedule for ${date}: ${metrics.coveredClientSlots}/${metrics.requiredClientSlots} client blocks covered.`
        : `Generated a complete schedule for ${date}: ${metrics.coveredClientSlots}/${metrics.requiredClientSlots} client blocks covered.`,
      after: {
        readiness,
        metrics,
        uncoveredRequirements: finalCoverage.uncoveredRequirements,
        managerGapCount,
        warningCount: warnings.length,
        reservedBreakCount: breakPlan.reservedBreaks.length,
        reliefSwapCount: breakPlan.reliefSwapCount,
        humanStyleBlockSwapCount: breakPlan.humanStyleBlockSwapCount,
        humanStylePenaltyBefore: breakPlan.humanStylePenaltyBefore,
        humanStylePenaltyAfter: breakPlan.humanStylePenaltyAfter,
        unplacedBreakStaffIds: breakPlan.unplacedBreakStaffIds,
        completeCoverage,
        partialBuild,
        coverageByRole,
        fixedNapSessionsApplied: fixedNapApplication.sessionCount,
        fixedNapClientsApplied: fixedNapApplication.clientCount,
        autoTemplateName: dayData.autoTemplateName,
        previousReferenceDate: dayData.previousReferenceDate,
        workbookTrainingApplied: workbookTraining.applied,
        workbookTrainingReferences: workbookTraining.referenceCount,
        workbookTrainingSourceWeek: workbookTraining.applied
          ? {
              start: workbookTraining.sourceWeekStart,
              end: workbookTraining.sourceWeekEnd,
            }
          : null,
        importedTrainingScheduleDays:
          historicalTraining.matchedScheduleDayCount,
        importedTrainingRecords: historicalTraining.matchedRecordCount,
      },
    });

    return NextResponse.json({
      success: true,
      regenerationSummary: {
        changed: persistence.changedCount,
        unchanged: persistence.unchangedCount,
        added: persistence.addedCount,
        removed: persistence.removedStaleCount,
        protected: protectedAssignments.length,
      },
      date,
      locationId,
      completeCoverage,
      partialBuild,
      message: partialBuild
        ? "The automatic scheduler built every assignment it could safely cover. The scheduler matched nap breaks to caregivers and checked relief coverage. Remaining client blocks were added to the manager Unplaced Assignments tray."
        : "All required client blocks are covered. The scheduler checked nap breaks and relief coverage.",
      readiness,
      metrics,
      warnings,
      calendarWarnings: dayData.calendarWarnings ?? [],
      uncoveredRequirements: finalCoverage.uncoveredRequirements,
      managerGapCount,
      templateMatchedBlocks: templatePinning.pinned.length,
      primaryTemplateBlocks: templatePinning.primaryCount,
      secondaryTemplateBlocks: templatePinning.secondaryCount,
      templateRejectedBlocks: templatePinning.rejected,
      reservedBreakCount: breakPlan.reservedBreaks.length,
      reliefSwapCount: breakPlan.reliefSwapCount,
      humanStyleBlockSwapCount: breakPlan.humanStyleBlockSwapCount,
      humanStylePenaltyBefore: breakPlan.humanStylePenaltyBefore,
      humanStylePenaltyAfter: breakPlan.humanStylePenaltyAfter,
      unplacedBreakStaffIds: breakPlan.unplacedBreakStaffIds,
      fixedNapSessionsApplied: fixedNapApplication.sessionCount,
      fixedNapClientsApplied: fixedNapApplication.clientCount,
      coverageByRole,
      autoTemplateName: dayData.autoTemplateName,
      previousReferenceDate: dayData.previousReferenceDate,
      workbookTrainingApplied: workbookTraining.applied,
      workbookTrainingReferences: workbookTraining.referenceCount,
      workbookTrainingSourceWeek: workbookTraining.applied
        ? {
            start: workbookTraining.sourceWeekStart,
            end: workbookTraining.sourceWeekEnd,
          }
        : null,
      importedTrainingScheduleDays:
        historicalTraining.matchedScheduleDayCount,
      importedTrainingRecords: historicalTraining.matchedRecordCount,
    });
  } catch (error) {
    if(error instanceof CalendarConnectionError) return NextResponse.json({error:error.message},{status:503});
    console.error("Schedule generation failed:", error);

    return NextResponse.json(
      { error: "The schedule could not be generated." },
      { status: 500 }
    );
  }
}
