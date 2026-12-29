import {validateFinalPlan} from "@/features/scheduler/engine/validateFinalPlan";
import { CalendarConnectionError } from "@/features/scheduler/server/connectedCalendar";
import { planStrictTemplateDay } from "@/features/scheduler/engine/strictTemplatePlan";
import { NextResponse } from "next/server";

import { auditFinalCoverage } from "@/features/scheduler/engine/auditFinalCoverage";
import { getEndTimeForSlot } from "@/features/scheduler/engine/dateUtils";
import type { SchedulerResult } from "@/features/scheduler/engine/types";
import { applyFixedNapSessions } from "@/features/scheduler/server/applyFixedNapSessions";
import { applyHistoricalTraining } from "@/features/scheduler/server/applyHistoricalTraining";
import { applyLivingstonWorkbookTrial } from "@/features/scheduler/server/applyLivingstonWorkbookTrial";
import { buildDaySchedulerInput,refreshWeeklyHours } from "@/features/scheduler/server/buildDaySchedulerInput";
import { persistScheduleReplacementSafely } from "@/features/scheduler/server/persistScheduleReplacementSafely";
import {
  AUTO_REPLACEABLE_ASSIGNMENT_FILTER,
  shouldKeepExistingAssignment,
} from "@/features/scheduler/server/schedulePersistencePolicy";
import { syncAutoUnplacedGaps } from "@/features/scheduler/server/syncAutoUnplacedGaps";
import {
  forbiddenResponse,
  requireApiSession,
  SCHEDULE_WRITE_ROLES,
  sessionCanAccessLocation,
  sessionHasAnyRole,
} from "@/lib/api/auth";
import { writeAuditLog } from "@/lib/api/audit";
import { connectToDatabase } from "@/lib/db";

type GenerateRangeRequest = {
  locationId?: string;
  startDate?: string;
  endDate?: string;
};

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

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

function dateIsValid(value: string): boolean {
  if (!DATE_PATTERN.test(value)) {
    return false;
  }

  const [yearText, monthText, dayText] = value.split("-");
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const parsed = new Date(Date.UTC(year, month - 1, day));

  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

function enumerateDates(startDate: string, endDate: string): string[] {
  const start = new Date(`${startDate}T12:00:00`);
  const end = new Date(`${endDate}T12:00:00`);
  const dates: string[] = [];

  if (
    Number.isNaN(start.getTime()) ||
    Number.isNaN(end.getTime()) ||
    start.getTime() > end.getTime()
  ) {
    return dates;
  }

  for (
    const cursor = new Date(start);
    cursor.getTime() <= end.getTime();
    cursor.setDate(cursor.getDate() + 1)
  ) {
    dates.push(cursor.toISOString().slice(0, 10));
  }

  return dates;
}

export async function POST(request: Request) {
  const auth = await requireApiSession();

  if (auth.error) {
    return auth.error;
  }

  if (!sessionHasAnyRole(auth.session, SCHEDULE_WRITE_ROLES)) {
    return forbiddenResponse();
  }

  try {
    const body = (await request.json()) as GenerateRangeRequest;
    const locationId = body.locationId?.trim();
    const startDate = body.startDate?.trim();
    const endDate = body.endDate?.trim();

    if (!locationId || !startDate || !endDate) {
      return NextResponse.json(
        { error: "Location, start date, and end date are required." },
        { status: 400 }
      );
    }

    if (!dateIsValid(startDate) || !dateIsValid(endDate)) {
      return NextResponse.json(
        { error: "Dates must use a real YYYY-MM-DD calendar date." },
        { status: 400 }
      );
    }

    const dates = enumerateDates(startDate, endDate);

    if (dates.length === 0 || dates.length > 14) {
      return NextResponse.json(
        { error: "Generate a range between 1 and 14 calendar days." },
        { status: 400 }
      );
    }

    if (!sessionCanAccessLocation(auth.session, locationId)) {
      return forbiddenResponse("You do not have access to this location.");
    }

    await connectToDatabase();

    // Resolve every weekday before the first replacement so a failed calendar
    // request cannot leave an earlier day regenerated.
    const inputs = new Map<string,Awaited<ReturnType<typeof buildDaySchedulerInput>>>();
    for (const date of dates) {
      const day = new Date(date+"T12:00:00Z").getUTCDay();
      if(day!==0&&day!==6) inputs.set(date,await buildDaySchedulerInput(locationId,date));
    }
    const results = [];

    for (const date of dates) {
      const weekday = new Date(`${date}T12:00:00`).getDay();

      if (weekday === 0 || weekday === 6) {
        results.push({
          date,
          skipped: true,
          reason: "Weekend skipped by work-week generation.",
        });
        continue;
      }

      const dayData = inputs.get(date)!;
      await refreshWeeklyHours(locationId,date,dayData.input);
    if(dayData.calendarWarnings?.some(w=>w.includes("need a matching scheduler profile")))
      return NextResponse.json({error:"Active calendar rows need matching scheduling profiles before generation. Refresh and review calendar warnings."},{status:409});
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
      const protectedAssignments = schedulerInput.existingAssignments.filter(
        shouldKeepExistingAssignment
      );

      const {coverageResult,breakPlan} = planStrictTemplateDay({
        ...schedulerInput,
        existingAssignments: protectedAssignments,
        referenceAssignments: schedulerInput.referenceAssignments.filter(a=>a.source!=="AUTO"&&!schedulerInput.existingAssignments.some(old=>old.id===a.id)),
      },dayData.extendedRules);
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
        results.push({
          date,
          skipped: true,
          reason:
            "Generation produced no replacement blocks, so the existing saved automatic schedule was preserved.",
          preservedAssignmentCount: persistence.preservedCount,
        });
        continue;
      }

      const managerGapCount = await syncAutoUnplacedGaps(
        locationId,
        date,
        finalCoverage.uncoveredRequirements,
        enrichedAssignments
      );

      const completeCoverage = metrics.uncoveredClientSlots === 0;

      results.push({
        date,
        skipped: false,
        completeCoverage,
        partialBuild: !completeCoverage,
        metrics,
        warningCount: coverageResult.warnings.length,
        uncoveredCount: finalCoverage.uncoveredRequirements.length,
        managerGapCount,
        reservedBreakCount: breakPlan.reservedBreaks.length,
        reliefSwapCount: breakPlan.reliefSwapCount,
        unplacedBreakStaffIds: breakPlan.unplacedBreakStaffIds,
        fixedNapSessionsApplied: fixedNapApplication.sessionCount,
        fixedNapClientsApplied: fixedNapApplication.clientCount,
        autoTemplateName: dayData.autoTemplateName,
        previousReferenceDate: dayData.previousReferenceDate,
        workbookTrainingApplied: workbookTraining.applied,
        workbookTrainingReferences: workbookTraining.referenceCount,
        importedTrainingScheduleDays:
          historicalTraining.matchedScheduleDayCount,
        importedTrainingRecords: historicalTraining.matchedRecordCount,
      });
    }

    await writeAuditLog({
      locationId,
      userId: auth.session.userId,
      action: "GENERATE_RANGE",
      entityType: "SCHEDULE_RANGE",
      entityId: `${startDate}:${endDate}`,
      summary: `Generated schedule range ${startDate} through ${endDate}. Fixed nap and speech events were protected before staff breaks, and partial days kept uncovered blocks in the manager tray.`,
      after: { results },
    });

    return NextResponse.json({
      success: true,
      startDate,
      endDate,
      results,
    });
  } catch (error) {
    if(error instanceof CalendarConnectionError) return NextResponse.json({error:error.message},{status:503});
    console.error("Schedule range generation failed:", error);

    return NextResponse.json(
      { error: "The schedule range could not be generated." },
      { status: 500 }
    );
  }
}
