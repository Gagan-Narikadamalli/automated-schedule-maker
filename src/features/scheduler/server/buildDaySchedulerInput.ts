import {syncProfiles,sourceRole,type Review} from "./syncProfiles";
import { Location } from "@/models/Location";
import {CalendarConnectionError, calendarProfileOverlay, getCalendarSnapshot} from "./connectedCalendar";
import { selectBestWeekdayTemplate } from "@/features/scheduler/server/selectBestWeekdayTemplate";
import {
  getDayKeys,
  getSlotsInsideTimeRange,
  patternMatchesDate,
  getEndTimeForSlot,
} from "@/features/scheduler/engine/dateUtils";
import type {
  SchedulerAssignment,
  SchedulerClient,
  SchedulerInput,
  SchedulerRules,
  SchedulerStaff,
  ServiceSetting,
  StaffRelationship,
  StaffRole,
  SupportLevel,
} from "@/features/scheduler/engine/types";
import { connectToDatabase } from "@/lib/db";
import { CallOut } from "@/models/CallOut";
import { ClientCallOut } from "@/models/ClientCallOut";
import { AttendanceOverride } from "@/models/AttendanceOverride";
import { applyAttendanceWindow, type AttendanceWindow } from "@/features/scheduler/engine/attendanceWindows";
import { Client } from "@/models/Client";
import { ScheduleAssignment } from "@/models/ScheduleAssignment";
import { ScheduleTemplate } from "@/models/ScheduleTemplate";
import { AppliedScheduleTemplate } from "@/models/AppliedScheduleTemplate";
import { WeekdayTemplatePreference } from "@/models/WeekdayTemplatePreference";
import { SchedulingRules } from "@/models/SchedulingRules";
import { SpeechSession } from "@/models/SpeechSession";
import { Staff } from "@/models/Staff";

type DatabaseRecord = Record<string, any>;
type TimeRange = {
  startTime: string;
  endTime: string;
};

export type ExtendedSchedulerRules = SchedulerRules & {
  breakWindowStart: string;
  breakWindowEnd: string;
  breakSchedulingEnabled: boolean;
  defaultBreakMinutes: number;
  breakEligibilityHours: number;
  scheduleStartTime: string;
  scheduleEndTime: string;
  fullTimeMinimumWeeklyHours: number;
  fullTimeMaximumWeeklyHours: number;
  partTimeMinimumWeeklyHours: number;
  partTimeMaximumWeeklyHours: number;
  napDurationRulesEnabled: boolean;
  napMinimumMinutes: number;
  napPreferredMinutes: number;
  napMaximumMinutes: number;
  speechDurationRulesEnabled: boolean;
  speechMinimumMinutes: number;
  speechPreferredMinutes: number;
  speechMaximumMinutes: number;
};

export type DaySchedulerData = {
  input: SchedulerInput;
  extendedRules: ExtendedSchedulerRules;
  staff: SchedulerStaff[];
  clients: SchedulerClient[];
  partialCallOuts: Array<{
    staffId: string;
    startTime: string;
    endTime: string;
  }>;
  autoTemplateName: string | null;
  previousReferenceDate: string | null;
  historicalReferenceDates: string[];
  review?:Review[];calendarWarnings?: string[];
  calendarByProfile?:Record<string,{name:string;status:string}>;connectedCalendar?:boolean; importedHours?:string[];
};

function formatLocalDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function getWeekStart(dateText: string): string {
  const date = new Date(`${dateText}T12:00:00`);
  const day = date.getDay();
  const daysSinceMonday = day === 0 ? 6 : day - 1;
  date.setDate(date.getDate() - daysSinceMonday);
  return formatLocalDate(date);
}

export function otherWeekDates(date:string){
  const start=getWeekStart(date);
  const end=new Date(start+"T12:00:00Z");
  end.setUTCDate(end.getUTCDate()+7);
  return {$gte:start,$lt:end.toISOString().slice(0,10),$ne:date};
}

// Range generation preloads attendance but must count replacements already
// committed for earlier days and saved client hours later in the same week.
export async function refreshWeeklyHours(locationId:string,date:string,input:SchedulerInput){
  const rows=await ScheduleAssignment.find({locationId,date:otherWeekDates(date),assignmentType:"CLIENT_1_TO_1"}).select("staffId assignmentType").lean();
  const hours=buildWeeklyClientHoursByStaff(rows as unknown as DatabaseRecord[],input.rules.slotLengthMinutes);
  for(const staff of input.staff)staff.scheduledWeeklyClientHoursBeforeDate=hours.get(staff.id)??0;
}

function getPreviousSameWeekdayDates(
  dateText: string,
  count: number
): string[] {
  const date = new Date(`${dateText}T12:00:00`);
  const dates: string[] = [];

  for (let index = 1; index <= count; index += 1) {
    const previousDate = new Date(date);
    previousDate.setDate(previousDate.getDate() - index * 7);
    dates.push(formatLocalDate(previousDate));
  }

  return dates;
}

function isDateInsideActiveRange(
  requestedDateText: string,
  startDateValue: unknown,
  endDateValue: unknown
): boolean {
  const requestedDate = new Date(`${requestedDateText}T12:00:00`);
  const startDate = new Date(String(startDateValue));
  const endDate = endDateValue ? new Date(String(endDateValue)) : null;

  if (
    Number.isNaN(requestedDate.getTime()) ||
    Number.isNaN(startDate.getTime())
  ) {
    return false;
  }

  startDate.setHours(0, 0, 0, 0);

  if (endDate) {
    endDate.setHours(23, 59, 59, 999);
  }

  return (
    requestedDate.getTime() >= startDate.getTime() &&
    requestedDate.getTime() <=
      (endDate?.getTime() ?? Number.POSITIVE_INFINITY)
  );
}

function getPatternSlots(
  patterns: DatabaseRecord[] | undefined,
  date: string
): string[] {
  const slots = new Set<string>();

  for (const pattern of patterns ?? []) {
    const days = Array.isArray(pattern.days)
      ? pattern.days.map((day: unknown) => String(day))
      : [];
    const startTime = String(pattern.startTime ?? "");
    const endTime = String(pattern.endTime ?? "");

    if (!startTime || !endTime || !patternMatchesDate(days, date)) {
      continue;
    }

    for (const slot of getSlotsInsideTimeRange(startTime, endTime)) {
      slots.add(slot);
    }
  }

  return [...slots].sort();
}

function removeBlockedSlots(
  slots: string[],
  ranges: TimeRange[]
): string[] {
  return slots.filter((slot) => {
    return !ranges.some((range) => {
      return slot < range.endTime && getEndTimeForSlot(slot) > range.startTime;
    });
  });
}

function getDefaultRules(): ExtendedSchedulerRules {
  return {
    maximumClientsPerTechPerDay: 3,
    maximumTechsPerClientPerDay: 3,
    minimumClientStaffAssignmentMinutes: 30,
    maximumClientStaffConsecutiveHours: 5,
    preventSameStaffClientRepeatSameDay: false,
    allowSameStaffClientRepeatForCoverageException: true,
    preferSameTeam: true,
    preferStaffContinuity: true,
    humanStyleBlockBalancingEnabled: true,
    preferredClientsPerStaffPerDay: 2,
    preferredStaffPerClientPerDay: 2,
    slotLengthMinutes: 30,
    preferredStaffPriority: 100,
    sameTeamPriority: 40,
    continuityPriority: 200,
    rotationPriority: 60,
    workloadBalancePriority: 0,
    clientHandoffPenaltyPriority: 200,
    staffScheduleCompactnessPriority: 8,
    minimalFixAllowProtectedRelocation: true,
    minimalFixAllowBreakRelocation: true,
    preserveManualOverrides: true,
    scheduleStabilityPriority: 140,
    weekdayTemplatePriority: 75,
    weeklyHoursPriority: 12,
    btCoveragePriority: 500,
    internCoveragePriority: 300,
    managerCoveragePriority: 125,
    bcbaCoveragePriority: 25,
    otherCoveragePriority: 75,
    autoUseWeekdayTemplate: true,
    autoUsePreviousWeekdaySchedule: true,
    breakWindowStart: "11:00",
    breakWindowEnd: "14:00",
    breakSchedulingEnabled: true,
    defaultBreakMinutes: 30,
    breakEligibilityHours: 0,
    scheduleStartTime: "08:00",
    scheduleEndTime: "20:00",
    fullTimeMinimumWeeklyHours: 30,
    fullTimeMaximumWeeklyHours: 40,
    partTimeMinimumWeeklyHours: 0,
    partTimeMaximumWeeklyHours: 29,
    napDurationRulesEnabled: true,
    napMinimumMinutes: 30,
    napPreferredMinutes: 30,
    napMaximumMinutes: 30,
    speechDurationRulesEnabled: true,
    speechMinimumMinutes: 30,
    speechPreferredMinutes: 30,
    speechMaximumMinutes: 30,
  };
}

function mapRules(document: DatabaseRecord | null): ExtendedSchedulerRules {
  const defaults = getDefaultRules();

  if (!document) {
    return defaults;
  }

  return {
    maximumClientsPerTechPerDay: Number(
      document.maximumClientsPerTechPerDay ??
        defaults.maximumClientsPerTechPerDay
    ),
    maximumTechsPerClientPerDay: Number(
      document.maximumTechsPerClientPerDay ??
        defaults.maximumTechsPerClientPerDay
    ),
    minimumClientStaffAssignmentMinutes: Number(
      document.minimumClientStaffAssignmentMinutes ??
        defaults.minimumClientStaffAssignmentMinutes
    ),
    maximumClientStaffConsecutiveHours: Number(
      document.maximumClientStaffConsecutiveHours ??
        defaults.maximumClientStaffConsecutiveHours
    ),
    preventSameStaffClientRepeatSameDay: Boolean(
      document.preventSameStaffClientRepeatSameDay ??
        defaults.preventSameStaffClientRepeatSameDay
    ),
    allowSameStaffClientRepeatForCoverageException: Boolean(
      document.allowSameStaffClientRepeatForCoverageException ??
        defaults.allowSameStaffClientRepeatForCoverageException
    ),
    preferSameTeam: Boolean(
      document.preferSameTeam ?? defaults.preferSameTeam
    ),
    preferStaffContinuity: Boolean(
      document.preferStaffContinuity ?? defaults.preferStaffContinuity
    ),
    humanStyleBlockBalancingEnabled: Boolean(
      document.humanStyleBlockBalancingEnabled ??
        defaults.humanStyleBlockBalancingEnabled
    ),
    preferredClientsPerStaffPerDay: Number(
      document.preferredClientsPerStaffPerDay ??
        defaults.preferredClientsPerStaffPerDay
    ),
    preferredStaffPerClientPerDay: Number(
      document.preferredStaffPerClientPerDay ??
        defaults.preferredStaffPerClientPerDay
    ),
    slotLengthMinutes: Number(
      document.slotLengthMinutes ?? defaults.slotLengthMinutes
    ),
    preferredStaffPriority: Number(
      document.preferredStaffPriority ?? defaults.preferredStaffPriority
    ),
    sameTeamPriority: Number(
      document.sameTeamPriority ?? defaults.sameTeamPriority
    ),
    continuityPriority: Number(
      document.continuityPriority ?? defaults.continuityPriority
    ),
    rotationPriority: Number(
      document.rotationPriority ?? defaults.rotationPriority
    ),
    workloadBalancePriority: Number(
      document.workloadBalancePriority ?? defaults.workloadBalancePriority
    ),
    clientHandoffPenaltyPriority: Number(
      document.clientHandoffPenaltyPriority ??
        defaults.clientHandoffPenaltyPriority
    ),
    staffScheduleCompactnessPriority: Number(
      document.staffScheduleCompactnessPriority ??
        defaults.staffScheduleCompactnessPriority
    ),
    minimalFixAllowProtectedRelocation: Boolean(
      document.minimalFixAllowProtectedRelocation ??
        defaults.minimalFixAllowProtectedRelocation
    ),
    minimalFixAllowBreakRelocation: Boolean(
      document.minimalFixAllowBreakRelocation ??
        defaults.minimalFixAllowBreakRelocation
    ),
    preserveManualOverrides: Boolean(
      document.preserveManualOverrides ??
        defaults.preserveManualOverrides
    ),
    scheduleStabilityPriority: Number(
      document.scheduleStabilityPriority ?? defaults.scheduleStabilityPriority
    ),
    weekdayTemplatePriority: Number(
      document.weekdayTemplatePriority ?? defaults.weekdayTemplatePriority
    ),
    weeklyHoursPriority: Number(
      document.weeklyHoursPriority ?? defaults.weeklyHoursPriority
    ),
    btCoveragePriority: Number(
      document.btCoveragePriority ?? defaults.btCoveragePriority
    ),
    internCoveragePriority: Number(
      document.internCoveragePriority ?? defaults.internCoveragePriority
    ),
    managerCoveragePriority: Number(
      document.managerCoveragePriority ?? defaults.managerCoveragePriority
    ),
    bcbaCoveragePriority: Number(
      document.bcbaCoveragePriority ?? defaults.bcbaCoveragePriority
    ),
    otherCoveragePriority: Number(
      document.otherCoveragePriority ?? defaults.otherCoveragePriority
    ),
    autoUseWeekdayTemplate: Boolean(
      document.autoUseWeekdayTemplate ?? defaults.autoUseWeekdayTemplate
    ),
    autoUsePreviousWeekdaySchedule: Boolean(
      document.autoUsePreviousWeekdaySchedule ??
        defaults.autoUsePreviousWeekdaySchedule
    ),
    breakWindowStart: String(
      document.breakWindowStart ?? defaults.breakWindowStart
    ),
    breakWindowEnd: String(
      document.breakWindowEnd ?? defaults.breakWindowEnd
    ),
    breakSchedulingEnabled: Boolean(
      document.breakSchedulingEnabled ??
        defaults.breakSchedulingEnabled
    ),
    defaultBreakMinutes: Number(
      document.defaultBreakMinutes ?? defaults.defaultBreakMinutes
    ),
    breakEligibilityHours: Number(
      document.breakEligibilityHours ?? defaults.breakEligibilityHours
    ),
    scheduleStartTime: String(
      document.scheduleStartTime ?? defaults.scheduleStartTime
    ),
    scheduleEndTime: String(
      document.scheduleEndTime ?? defaults.scheduleEndTime
    ),
    fullTimeMinimumWeeklyHours: Number(
      document.fullTimeMinimumWeeklyHours ??
        defaults.fullTimeMinimumWeeklyHours
    ),
    fullTimeMaximumWeeklyHours: Number(
      document.fullTimeMaximumWeeklyHours ??
        defaults.fullTimeMaximumWeeklyHours
    ),
    partTimeMinimumWeeklyHours: Number(
      document.partTimeMinimumWeeklyHours ??
        defaults.partTimeMinimumWeeklyHours
    ),
    partTimeMaximumWeeklyHours: Number(
      document.partTimeMaximumWeeklyHours ??
        defaults.partTimeMaximumWeeklyHours
    ),
    napDurationRulesEnabled: Boolean(
      document.napDurationRulesEnabled ??
        defaults.napDurationRulesEnabled
    ),
    napMinimumMinutes: Number(
      document.napMinimumMinutes ?? defaults.napMinimumMinutes
    ),
    napPreferredMinutes: Number(
      document.napPreferredMinutes ?? defaults.napPreferredMinutes
    ),
    napMaximumMinutes: Number(
      document.napMaximumMinutes ?? defaults.napMaximumMinutes
    ),
    speechDurationRulesEnabled: Boolean(
      document.speechDurationRulesEnabled ??
        defaults.speechDurationRulesEnabled
    ),
    speechMinimumMinutes: Number(
      document.speechMinimumMinutes ?? defaults.speechMinimumMinutes
    ),
    speechPreferredMinutes: Number(
      document.speechPreferredMinutes ?? defaults.speechPreferredMinutes
    ),
    speechMaximumMinutes: Number(
      document.speechMaximumMinutes ?? defaults.speechMaximumMinutes
    ),
  };
}

export function applyTemplateLearningProfiles(
  rules: ExtendedSchedulerRules,
  templates: DatabaseRecord[]
): ExtendedSchedulerRules {
  if (!rules.autoUseWeekdayTemplate || templates.length === 0) {
    return rules;
  }

  const profiles = templates
    .map((template) => ({
      profile:
        template.learningProfile &&
        typeof template.learningProfile === "object"
          ? (template.learningProfile as DatabaseRecord)
          : null,
      weight:
        template.learningOnly === true
          ? 64
          : Math.max(
              Array.isArray(template.assignments)
                ? Math.min(template.assignments.length, 96)
                : 1,
              1
            ),
    }))
    .filter(
      (
        item
      ): item is { profile: DatabaseRecord; weight: number } =>
        Boolean(item.profile)
    );

  if (profiles.length === 0) {
    return rules;
  }

  const weightedNumber = (
    field: string,
    fallback: number,
    minimum: number,
    maximum: number
  ) => {
    let weightedTotal = 0;
    let totalWeight = 0;

    for (const { profile, weight } of profiles) {
      const numeric = Number(profile[field]);

      if (!Number.isFinite(numeric)) {
        continue;
      }

      weightedTotal += numeric * weight;
      totalWeight += weight;
    }

    if (totalWeight <= 0) {
      return fallback;
    }

    return Math.min(
      Math.max(weightedTotal / totalWeight, minimum),
      maximum
    );
  };

  return {
    ...rules,
    humanStyleBlockBalancingEnabled:
      profiles.some(
        ({ profile }) =>
          profile.humanStyleBlockBalancingEnabled === true
      ) ||
      rules.humanStyleBlockBalancingEnabled,
    preferredClientsPerStaffPerDay: weightedNumber(
      "preferredClientsPerStaffPerDay",
      rules.preferredClientsPerStaffPerDay ?? 2,
      1,
      6
    ),
    preferredStaffPerClientPerDay: weightedNumber(
      "preferredStaffPerClientPerDay",
      rules.preferredStaffPerClientPerDay ?? 2,
      1,
      6
    ),
    continuityPriority: weightedNumber(
      "continuityPriority",
      rules.continuityPriority,
      0,
      500
    ),
    clientHandoffPenaltyPriority: weightedNumber(
      "clientHandoffPenaltyPriority",
      rules.clientHandoffPenaltyPriority,
      0,
      500
    ),
    workloadBalancePriority: weightedNumber(
      "workloadBalancePriority",
      rules.workloadBalancePriority,
      0,
      500
    ),
    staffScheduleCompactnessPriority: weightedNumber(
      "staffScheduleCompactnessPriority",
      rules.staffScheduleCompactnessPriority,
      0,
      500
    ),
  };
}

function normalizeServiceSetting(value: unknown): ServiceSetting {
  if (value === "IN_HOME" || value === "BOTH") {
    return value;
  }

  return "IN_CENTER";
}

function normalizeSupportLevel(value: unknown): SupportLevel {
  if (
    value === "STANDARD" ||
    value === "ROTATION" ||
    value === "HIGH_SUPPORT"
  ) {
    return value;
  }

  return "ONE_TO_ONE";
}

function normalizeStaffRole(value: unknown): StaffRole {
  if (
    value === "BT" ||
    value === "RBT" ||
    value === "INTERN" ||
    value === "OFFICE_MANAGER" ||
    value === "DIRECTOR" ||
    value === "BCBA" ||
    value === "OTHER"
  ) {
    return value;
  }

  return "OTHER";
}

function defaultRotationRules(supportLevel: SupportLevel) {
  if (supportLevel === "HIGH_SUPPORT") {
    return {
      maxConsecutiveBlocksWithSameStaff: 2,
      desiredDifferentStaffPerDay: 3,
    };
  }

  if (supportLevel === "ROTATION") {
    return {
      maxConsecutiveBlocksWithSameStaff: 4,
      desiredDifferentStaffPerDay: 2,
    };
  }

  return {
    maxConsecutiveBlocksWithSameStaff: 0,
    desiredDifferentStaffPerDay: 1,
  };
}

function buildWeeklyClientHoursByStaff(
  assignmentDocuments: DatabaseRecord[],
  slotLengthMinutes: number
): Map<string, number> {
  const hoursByStaff = new Map<string, number>();
  const slotHours = slotLengthMinutes / 60;

  for (const assignment of assignmentDocuments) {
    if (String(assignment.assignmentType) !== "CLIENT_1_TO_1") {
      continue;
    }

    const staffId = String(assignment.staffId ?? "");

    if (!staffId) {
      continue;
    }

    hoursByStaff.set(
      staffId,
      (hoursByStaff.get(staffId) ?? 0) + slotHours
    );
  }

  return hoursByStaff;
}

function mapStaff(
  staffDocuments: DatabaseRecord[],
  callOuts: DaySchedulerData["partialCallOuts"],
  attendanceOverrides: Map<string, AttendanceWindow>,
  date: string,
  weeklyClientHoursByStaff: Map<string, number>,
  rules: ExtendedSchedulerRules
): SchedulerStaff[] {
  return staffDocuments
    .filter((staffMember) => {
      return isDateInsideActiveRange(
        date,
        staffMember.startDate,
        staffMember.endDate
      );
    })
    .map((staffMember) => {
      const staffId = String(staffMember._id);
      const unavailableRanges: TimeRange[] = callOuts
        .filter((callOut) => callOut.staffId === staffId)
        .map((callOut) => ({
          startTime: callOut.startTime,
          endTime: callOut.endTime,
        }));

      const normalAvailableSlots = getPatternSlots(
        staffMember.shiftPatterns,
        date
      );
      const availableSlots = applyAttendanceWindow(
        removeBlockedSlots(normalAvailableSlots, unavailableRanges),
        attendanceOverrides.get(staffId)
      );
      const employeeType = String(
        staffMember.employeeType ?? "FULL_TIME"
      );
      const fallbackMinimumWeeklyHours =
        employeeType === "PART_TIME"
          ? rules.partTimeMinimumWeeklyHours
          : rules.fullTimeMinimumWeeklyHours;
      const fallbackMaximumWeeklyHours =
        employeeType === "PART_TIME"
          ? rules.partTimeMaximumWeeklyHours
          : rules.fullTimeMaximumWeeklyHours;
      const configuredMinimumWeeklyHours = Number(
        staffMember.minimumWeeklyHours ?? fallbackMinimumWeeklyHours
      );
      const configuredMaximumWeeklyHours = Number(
        staffMember.maximumWeeklyHours ?? fallbackMaximumWeeklyHours
      );
      const configuredTargetWeeklyHours = Number(
        staffMember.targetWeeklyHours ?? 0
      );

      return {
        id: staffId,
        name: String(staffMember.fullName ?? ""),
        role: normalizeStaffRole(staffMember.role),
        teamId: staffMember.teamId
          ? String(staffMember.teamId)
          : undefined,
        teamIds: Array.isArray(staffMember.teamIds) && staffMember.teamIds.length > 0
          ? staffMember.teamIds.map((teamId: unknown) => String(teamId))
          : staffMember.teamId ? [String(staffMember.teamId)] : [],
        serviceSetting: normalizeServiceSetting(
          staffMember.serviceSetting
        ),
        availableSlots,
        maximumDailyHours:
          (availableSlots.length * rules.slotLengthMinutes) / 60,
        minimumWeeklyHours: Math.max(
          configuredMinimumWeeklyHours,
          0
        ),
        targetWeeklyHours:
          configuredTargetWeeklyHours > 0
            ? configuredTargetWeeklyHours
            : undefined,
        maximumWeeklyHours:
          configuredMaximumWeeklyHours > 0
            ? configuredMaximumWeeklyHours
            : undefined,
        scheduledWeeklyClientHoursBeforeDate:
          weeklyClientHoursByStaff.get(staffId) ?? 0,
      };
    });
}

function mapClients(
  clientDocuments: DatabaseRecord[],
  speechSessions: DatabaseRecord[],
  attendanceOverrides: Map<string, AttendanceWindow>,
  date: string
): SchedulerClient[] {
  const activeClients = clientDocuments.filter((client) => {
    return isDateInsideActiveRange(
      date,
      client.startDate,
      client.endDate
    );
  });
  const activeClientIds = new Set(
    activeClients.map((client) => String(client._id))
  );

  const speechSlotsByClient = new Map<string, Set<string>>();

  for (const session of speechSessions) {
    const clientId = String(session.clientId ?? "");
    const startTime = String(session.startTime ?? "");

    if (
      !activeClientIds.has(clientId) ||
      !startTime
    ) {
      continue;
    }

    const slots = speechSlotsByClient.get(clientId) ?? new Set<string>();

    // Speech is always a fixed 30-minute appointment. Legacy records that
    // once contained a larger range are intentionally normalized to their
    // first schedule block so Speech cannot consume an entire flexible window.
    slots.add(startTime);
    speechSlotsByClient.set(clientId, slots);
  }

  return activeClients.map((client) => {
    const clientId = String(client._id);
    const attendanceSlots = applyAttendanceWindow(
      getPatternSlots(client.attendancePatterns, date),
      attendanceOverrides.get(clientId)
    );
    const napSlots: string[] = [];
    const speechSlots = [
      ...(speechSlotsByClient.get(clientId) ?? new Set<string>()),
    ].sort();
    const blockedSlots = new Set([...napSlots, ...speechSlots]);
    const staffRelationships: Record<string, StaffRelationship> = {};

    for (const relationship of client.staffRelationships ?? []) {
      if (!relationship.staffId || !relationship.relationship) {
        continue;
      }

      const relationshipValue = String(relationship.relationship);

      if (
        relationshipValue === "PREFERRED" ||
        relationshipValue === "ALLOWED" ||
        relationshipValue === "HARD_RESTRICTION"
      ) {
        staffRelationships[String(relationship.staffId)] =
          relationshipValue;
      }
    }

    const supportLevel = normalizeSupportLevel(client.supportLevel);
    const defaults = defaultRotationRules(supportLevel);
    const configuredMaxConsecutive = Number(
      client.maxConsecutiveBlocksWithSameStaff ??
        defaults.maxConsecutiveBlocksWithSameStaff
    );
    const configuredDesiredDifferentStaff = Number(
      client.desiredDifferentStaffPerDay ??
        defaults.desiredDifferentStaffPerDay
    );

    return {
      id: clientId,
      displayCode: String(client.displayCode ?? ""),
      teamId: client.teamId
        ? String(client.teamId)
        : undefined,
      serviceSetting: normalizeServiceSetting(
        client.serviceSetting
      ),
      supportLevel,
      requiredSlots: attendanceSlots.filter(
        (slot) => !blockedSlots.has(slot)
      ),
      napSlots,
      speechSlots,
      staffRelationships,
      maxConsecutiveBlocksWithSameStaff:
        configuredMaxConsecutive > 0
          ? configuredMaxConsecutive
          : undefined,
      desiredDifferentStaffPerDay: Math.max(
        configuredDesiredDifferentStaff,
        1
      ),
    };
  });
}

function mapExistingAssignments(
  assignmentDocuments: DatabaseRecord[]
): SchedulerAssignment[] {
  return assignmentDocuments.map((assignment) => {
    return {
      id: String(assignment._id),
      staffId: String(assignment.staffId),
      clientId: assignment.clientId
        ? String(assignment.clientId)
        : undefined,
      startTime: String(assignment.startTime),
      assignmentType:
        assignment.assignmentType as SchedulerAssignment["assignmentType"],
      source: assignment.source as SchedulerAssignment["source"],
      locked:
        Boolean(assignment.locked) ||
        Boolean(assignment.manuallyOverridden),
      note: assignment.note
        ? String(assignment.note)
        : undefined,
    };
  });
}

function mapReferenceAssignments(
  records: DatabaseRecord[],
  source: "TEMPLATE" | "COPIED",
  staff: SchedulerStaff[],
  clients: SchedulerClient[],
  label: string
): SchedulerAssignment[] {
  const staffById = new Map(
    staff.map((staffMember) => [staffMember.id, staffMember])
  );
  const clientById = new Map(
    clients.map((client) => [client.id, client])
  );
  const references: SchedulerAssignment[] = [];

  records.forEach((assignment, index) => {
    const assignmentType = String(
      assignment.assignmentType ?? ""
    ) as SchedulerAssignment["assignmentType"];
    const staffId = String(assignment.staffId ?? "");
    const clientId = assignment.clientId
      ? String(assignment.clientId)
      : undefined;
    const startTime = String(assignment.startTime ?? "");
    const staffMember = staffById.get(staffId);

    if (!staffMember || !startTime) {
      return;
    }

    if (!staffMember.availableSlots.includes(startTime)) {
      return;
    }

    if (assignmentType === "CLIENT_1_TO_1") {
      const client = clientId
        ? clientById.get(clientId)
        : undefined;

      if (!client || !client.requiredSlots.includes(startTime)) {
        return;
      }
    } else if (
      assignmentType !== "BREAK" &&
      assignmentType !== "BREAK_NAP" &&
      assignmentType !== "BREAK_SPEECH"
    ) {
      return;
    }

    references.push({
      id: `${source.toLowerCase()}-${index}-${staffId}-${startTime}`,
      staffId,
      clientId: assignmentType === "CLIENT_1_TO_1" ? clientId : undefined,
      startTime,
      assignmentType,
      source,
      locked: false,
      note: label,
    });
  });

  return references;
}

export async function buildDaySchedulerInput(
  locationId: string,
  date: string, allowReview=false, includeUnavailableAssignments=false
): Promise<DaySchedulerData> {
  await connectToDatabase();

  const dayOfWeek = getDayKeys(date)[0] ?? "";

  const previousSameWeekdayDates = getPreviousSameWeekdayDates(
    date,
    8
  );

  const location = await Location.findOne({_id:locationId,active:true}).select("code attendanceSource").lean() as {code?:string;attendanceSource?:string}|null;
  if(!location?.code)throw new CalendarConnectionError("Select an active clinic.");
  const snapshot = location?.attendanceSource !== "MANUAL" && location?.code ? await getCalendarSnapshot(location.code,date) : null;
  if(location?.attendanceSource==="CONNECTED"&&!snapshot)throw new CalendarConnectionError("The selected clinic calendar connection is not available.");
  const review=snapshot?await syncProfiles(locationId,snapshot):[];
  const [
    rawStaff,
    rawClients,
    rawCallOuts,
    rawClientCallOuts,
    rawAttendanceOverrides,
    rawSpeechSessions,
    rawAssignments,
    rawRules,
    rawTemplates,
    rawPreviousWeekdayAssignments,
    rawEarlierWeekAssignments,
  ] = await Promise.all([
    Staff.find({ locationId, active: true, onHold: { $ne: true } })
      .sort({ fullName: 1 })
      .lean(),
    Client.find({ locationId, active: true })
      .sort({ displayCode: 1 })
      .lean(),
    CallOut.find({ locationId, date }).lean(),
    ClientCallOut.find({ locationId, date }).select('clientId').lean(),
    AttendanceOverride.find({ locationId, date }).lean(),
    SpeechSession.find({ locationId, date }).lean(),
    ScheduleAssignment.find({ locationId, date }).lean(),
    SchedulingRules.findOne({ locationId }).lean(),
    dayOfWeek
      ? ScheduleTemplate.find({
          locationId,
          dayOfWeek,
          active: true,
        })
          .sort({ updatedAt: -1, createdAt: -1 })
          .lean()
      : Promise.resolve([]),
    ScheduleAssignment.find({
      locationId,
      date: {
        $in: previousSameWeekdayDates,
      },
    })
      .sort({ date: -1, startTime: 1 })
      .lean(),
    ScheduleAssignment.find({
      locationId,
      date: otherWeekDates(date),
      assignmentType: "CLIENT_1_TO_1",
    }).lean(),
  ]);

  let staffDocuments = rawStaff as unknown as DatabaseRecord[];
  let clientDocuments = rawClients as unknown as DatabaseRecord[];
  const calendarWarnings:string[] = [];
  const importedHours:string[]=[];
  const calendarByProfile:Record<string,{name:string;status:string}>={};
  if(snapshot){
    const staffOverlay=calendarProfileOverlay(snapshot,staffDocuments,"employee");
    const clientOverlay=calendarProfileOverlay(snapshot,clientDocuments,"client");
    staffDocuments=staffOverlay.profiles.filter(p=>p.calendarEligible).map(p=>{
      const person=snapshot.people.find(row=>row.kind==="employee"&&row.id===p.calendarSourceId)!;
      const role=sourceRole(person);
      return {...p,fullName:[person.firstName,person.lastName].join(" ").trim(),role:role==="OTHER"?p.role:role};
    });
    clientDocuments=clientOverlay.profiles.filter(p=>p.calendarEligible).map(p=>{
      const person=snapshot.people.find(row=>row.kind==="client"&&row.id===p.calendarSourceId)!;
      return {...p,serviceSetting:/home/i.test(person.category||"")?"IN_HOME":person.category?"IN_CENTER":p.serviceSetting};
    });
    if(allowReview)for(const person of snapshot.people){
      const records=person.kind==="employee"?staffOverlay.profiles:clientOverlay.profiles;
      const row=records.find(r=>r.calendarSourceId===person.id);
      const status=snapshot.holiday?"Holiday":person.active===false?"Inactive":person.onHold?"On hold":
        person.startDate&&date<person.startDate?"Starts "+person.startDate:
        person.endDate&&date>person.endDate?"Ended "+person.endDate:
        !row?"Review profile":row.calendarRanges.map((range:{startTime:string,endTime:string})=>range.startTime+"–"+range.endTime).join(", ")||"Off";
      if(row)calendarByProfile[person.kind+":"+row._id]={name:(person.firstName+" "+person.lastName).trim(),status};
      importedHours.push([person.kind==="employee"?"Staff":"Client",person.firstName+" "+person.lastName,status].join(" · "));
    }
    calendarWarnings.push(...staffOverlay.warnings,...clientOverlay.warnings);
    if(!allowReview&&calendarWarnings.some(w=>w.includes("need a matching scheduler profile")||w.includes("Review before scheduling.")))throw new CalendarConnectionError("Review calendar profile links and attendance times before scheduling.");
  }
  const speechSessions = rawSpeechSessions as unknown as DatabaseRecord[];
  const assignmentDocuments = rawAssignments as unknown as DatabaseRecord[];
  const rulesDocument = rawRules as unknown as DatabaseRecord | null;
  const templateDocuments =
    rawTemplates as unknown as DatabaseRecord[];
  const previousWeekdayAssignments =
    rawPreviousWeekdayAssignments as unknown as DatabaseRecord[];
  const earlierWeekAssignments =
    rawEarlierWeekAssignments as unknown as DatabaseRecord[];
  const extendedRules = applyTemplateLearningProfiles(
    mapRules(rulesDocument),
    templateDocuments
  );

  const staffAttendanceOverrides = new Map<string, AttendanceWindow>();
  const clientAttendanceOverrides = new Map<string, AttendanceWindow>();
  for (const record of rawAttendanceOverrides as unknown as DatabaseRecord[]) {
    const entry: AttendanceWindow = {
      mode: record.mode === "IN" ? "IN" : "OUT",
      startTime: String(record.startTime),
      endTime: String(record.endTime),
    };
    if (record.personType === "staff") staffAttendanceOverrides.set(String(record.personId), entry);
    if (record.personType === "client") clientAttendanceOverrides.set(String(record.personId), entry);
  }
  const partialCallOuts = (
    rawCallOuts as unknown as DatabaseRecord[]
  ).filter((record) => !staffAttendanceOverrides.has(String(record.staffId))).map((callOut) => ({
    staffId: String(callOut.staffId),
    startTime: String(callOut.startTime),
    endTime: String(callOut.endTime),
  }));

  const weeklyClientHoursByStaff = buildWeeklyClientHoursByStaff(
    earlierWeekAssignments,
    extendedRules.slotLengthMinutes
  );
  const staff = mapStaff(
    staffDocuments,
    partialCallOuts,
    staffAttendanceOverrides,
    date,
    weeklyClientHoursByStaff,
    extendedRules
  );
  const absentClientIds = new Set((rawClientCallOuts as unknown as DatabaseRecord[])
    .map((row) => String(row.clientId))
    .filter((id) => !clientAttendanceOverrides.has(id)));
  const clients = mapClients(
    clientDocuments.filter((row) => !absentClientIds.has(String(row._id))),
    speechSessions,
    clientAttendanceOverrides,
    date
  );
  const schedulableStaffIds = new Set(staff.map((staffMember) => staffMember.id));
  const existingAssignments = mapExistingAssignments(
    assignmentDocuments.filter((assignment) =>
      includeUnavailableAssignments || schedulableStaffIds.has(String(assignment.staffId)) || assignment.locked || assignment.source === "MANUAL"
    )
  );

  const weekdayPreference = await WeekdayTemplatePreference.findOne({ locationId, dayOfWeek }).lean() as
    { firstTemplateId?: unknown; secondTemplateId?: unknown; previousWeekFirst?: boolean } | null;
  const chooseConfiguredTemplate = (id: unknown): DatabaseRecord | null =>
    id ? templateDocuments.find((item) => String(item._id) === String(id) && item.active !== false && item.learningOnly !== true) ?? null : null;
  const configuredFirst = chooseConfiguredTemplate(weekdayPreference?.firstTemplateId);
  const configuredSecond = chooseConfiguredTemplate(weekdayPreference?.secondTemplateId);

  const explicitChoice = await AppliedScheduleTemplate.findOne({ locationId, date }).select("templateId").lean() as
    { templateId?: unknown } | null;
  const explicitTemplate = explicitChoice?.templateId
    ? await ScheduleTemplate.findOne({
        _id: explicitChoice.templateId, locationId, dayOfWeek, active: true, learningOnly: { $ne: true },
      }).lean() as unknown as DatabaseRecord | null
    : null;
  // A saved sheet for the requested exact date outranks other workbook
  // sheets of the same weekday. This works for every weekday, not Thursday only.
  const exactDatedWorkbookTemplate = templateDocuments.find((template) =>
    template.active !== false &&
    template.learningOnly !== true &&
    template.sourceType === "HISTORICAL_WORKBOOK" &&
    String(template.sourceDate ?? "") === date
  ) ?? null;
  const datedTemplates = templateDocuments.filter(t => t.learningOnly !== true &&
    t.active !== false && t.assignments?.length && (!t.sourceDate || String(t.sourceDate) <= date))
    .sort((a,b)=>String(b.sourceDate ?? b.createdAt ?? "").localeCompare(String(a.sourceDate ?? a.createdAt ?? "")));
  const primaryExactTemplate = explicitTemplate ?? configuredFirst ?? exactDatedWorkbookTemplate ??
    (extendedRules.autoUseWeekdayTemplate ? datedTemplates[0] ?? selectBestWeekdayTemplate(templateDocuments.filter(t=>!t.sourceDate), staff, clients) : null);

  // Applying a template to a specific date is an explicit manager choice.
  // Its saved reference cells outrank automatic weekday-template selection
  // on the next Generate Day run. Otherwise generation may silently choose a
  // different Thursday template and discard what the manager just applied.

  // Saved workbook templates are the ONLY automatic exact references.
  // Never reconstruct "last week" from the prior MongoDB schedule: old staff
  // and client ids can be stale, and that saved day may not match the workbook.
  // Each layer only claims cells unfilled by the earlier layer.
  const priorWorkbookDate = new Date(`${date}T12:00:00Z`);
  priorWorkbookDate.setUTCDate(priorWorkbookDate.getUTCDate() - 7);
  const previousWeekWorkbookTemplate = templateDocuments.find((template) =>
    template.learningOnly !== true &&
    template.active !== false &&
    template.sourceType === "HISTORICAL_WORKBOOK" &&
    String(template.sourceDate ?? "") === priorWorkbookDate.toISOString().slice(0, 10)
  ) ?? null;
  const secondaryTemplate=[configuredSecond,previousWeekWorkbookTemplate,...datedTemplates]
    .find(t=>t&&t.assignments?.length&&String(t._id)!==String(primaryExactTemplate?._id));
  const orderedExactTemplates =
    [primaryExactTemplate,primaryExactTemplate ? secondaryTemplate : null]
      .filter((item): item is DatabaseRecord => Boolean(item))
      .filter((item,index,array)=>array.findIndex(candidate=>String(candidate._id)===String(item._id))===index);
  const templateReferences = orderedExactTemplates.flatMap((template,index) =>
    mapReferenceAssignments(template.assignments, "TEMPLATE", staff, clients,
      `Priority ${index + 1} saved workbook template: ${String(template.name ?? "")}.`
    ).map(reference => ({...reference,id:`configured-${index}-${reference.id}`}))
  );

  const historicalReferenceDates = [
    ...new Set(
      previousWeekdayAssignments
        .map((assignment) => String(assignment.date ?? ""))
        .filter(Boolean)
    ),
  ];
  // Historical dates remain visible for diagnostics, but are not scheduled
  // as previous-week references. All matching comes from saved templates.
  const latestPreviousReferenceDate: string | null = null;

  const fullDayCallOutStaffIds = [
    ...partialCallOuts.filter((record) => record.startTime <= "08:00" && record.endTime >= "20:00").map((record) => record.staffId),
    ...[...staffAttendanceOverrides.entries()].filter(([, record]) => record.mode === "OUT" && record.startTime <= "08:00" && record.endTime >= "20:00").map(([id]) => id),
  ];

  const input: SchedulerInput = {
    staff,
    clients,
    existingAssignments,
    referenceAssignments: [
      ...existingAssignments.filter(
        (assignment) =>
          (assignment.source === "TEMPLATE" ||
            assignment.locked || assignment.source === "MANUAL") &&
          (assignment.assignmentType === "CLIENT_1_TO_1" ||
            assignment.assignmentType === "BREAK" ||
            assignment.assignmentType === "BREAK_NAP" ||
            assignment.assignmentType === "BREAK_SPEECH")
      ),
      // Exact reuse order is intentional: last week's same weekday first,
      // then this week's selected weekday template, then normal rules.
      ...templateReferences,
    ],
    callOutStaffIds: fullDayCallOutStaffIds,
    rules: {
      maximumClientsPerTechPerDay:
        extendedRules.maximumClientsPerTechPerDay,
      maximumTechsPerClientPerDay:
        extendedRules.maximumTechsPerClientPerDay,
      minimumClientStaffAssignmentMinutes:
        extendedRules.minimumClientStaffAssignmentMinutes,
      maximumClientStaffConsecutiveHours:
        extendedRules.maximumClientStaffConsecutiveHours,
      preventSameStaffClientRepeatSameDay:
        extendedRules.preventSameStaffClientRepeatSameDay,
      allowSameStaffClientRepeatForCoverageException:
        extendedRules.allowSameStaffClientRepeatForCoverageException,
      preferSameTeam:
        extendedRules.preferSameTeam,
      preferStaffContinuity:
        extendedRules.preferStaffContinuity,
      humanStyleBlockBalancingEnabled:
        extendedRules.humanStyleBlockBalancingEnabled,
      preferredClientsPerStaffPerDay:
        extendedRules.preferredClientsPerStaffPerDay,
      preferredStaffPerClientPerDay:
        extendedRules.preferredStaffPerClientPerDay,
      slotLengthMinutes:
        extendedRules.slotLengthMinutes,
      preferredStaffPriority:
        extendedRules.preferredStaffPriority,
      sameTeamPriority:
        extendedRules.sameTeamPriority,
      continuityPriority:
        extendedRules.continuityPriority,
      rotationPriority:
        extendedRules.rotationPriority,
      workloadBalancePriority:
        extendedRules.workloadBalancePriority,
      clientHandoffPenaltyPriority:
        extendedRules.clientHandoffPenaltyPriority,
      staffScheduleCompactnessPriority:
        extendedRules.staffScheduleCompactnessPriority,
      minimalFixAllowProtectedRelocation:
        extendedRules.minimalFixAllowProtectedRelocation,
      minimalFixAllowBreakRelocation:
        extendedRules.minimalFixAllowBreakRelocation,
      preserveManualOverrides:
        extendedRules.preserveManualOverrides,
      scheduleStabilityPriority:
        extendedRules.scheduleStabilityPriority,
      weekdayTemplatePriority:
        extendedRules.weekdayTemplatePriority,
      weeklyHoursPriority:
        extendedRules.weeklyHoursPriority,
      btCoveragePriority:
        extendedRules.btCoveragePriority,
      internCoveragePriority:
        extendedRules.internCoveragePriority,
      managerCoveragePriority:
        extendedRules.managerCoveragePriority,
      bcbaCoveragePriority:
        extendedRules.bcbaCoveragePriority,
      otherCoveragePriority:
        extendedRules.otherCoveragePriority,
      autoUseWeekdayTemplate:
        extendedRules.autoUseWeekdayTemplate,
      autoUsePreviousWeekdaySchedule:
        extendedRules.autoUsePreviousWeekdaySchedule,
    },
  };

  return {
    input,calendarWarnings,calendarByProfile,importedHours,connectedCalendar:!!snapshot,review,
    extendedRules,
    staff,
    clients,
    partialCallOuts,
    autoTemplateName:
      primaryExactTemplate
        ? String(primaryExactTemplate.name ?? "") || null
        : extendedRules.autoUseWeekdayTemplate &&
            templateDocuments.length > 0
          ? `${templateDocuments.length} learning/reference profile(s)`
          : null,
    previousReferenceDate: latestPreviousReferenceDate,
    historicalReferenceDates:
      extendedRules.autoUsePreviousWeekdaySchedule
        ? historicalReferenceDates
        : [],
  };
}
