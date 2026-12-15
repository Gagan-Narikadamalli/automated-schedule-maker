import assert from "node:assert/strict";
import {answerCalendarQuestion,calendarIntent,workWeek,type CalendarCard} from "../src/features/ai/calendarActions";
import {comparePlans, fingerprint, planDetails} from "../src/features/ai/calendarPlanner";
import type {SchedulerInput} from "../src/features/scheduler/engine/types";
import {POST} from "../src/app/api/ai/calendar/route";

async function verify(){
  assert.deepEqual(workWeek("2027-01-01"),{startDate:"2026-12-28",endDate:"2027-01-01"});
  assert.equal(calendarIntent("Please generate the schedule."),"preview");
  assert.equal(calendarIntent("Do not generate a schedule"),null);
  assert.equal(calendarIntent("Generate a schedule for next Friday"),null);
  const input:SchedulerInput={
    staff:[{id:"a",name:"Staff A",role:"BT",availableSlots:["11:30","12:00","12:30"],serviceSetting:"IN_CENTER"}],
    clients:[{id:"c",displayCode:"C1",requiredSlots:["11:30","12:30"],napSlots:["12:00"],speechSlots:[],supportLevel:"ONE_TO_ONE",serviceSetting:"IN_CENTER",staffRelationships:{}}],
    existingAssignments:[],referenceAssignments:[],callOutStaffIds:[],
    rules:{
  maximumClientsPerTechPerDay: 6,
  maximumTechsPerClientPerDay: 4,
  minimumClientStaffAssignmentMinutes: 30,
  maximumClientStaffConsecutiveHours: 4,
  preventSameStaffClientRepeatSameDay: true,
  allowSameStaffClientRepeatForCoverageException: true,
  preferSameTeam: true,
  preferStaffContinuity: true,
  slotLengthMinutes: 30,
  preferredStaffPriority: 100,
  sameTeamPriority: 40,
  continuityPriority: 35,
  rotationPriority: 60,
  workloadBalancePriority: 10,
  clientHandoffPenaltyPriority: 25,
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
  autoUseHistoricalPatterns: true,
  historicalPairingPriority: 70,
  historicalSlotPriority: 90,
  historicalBreakPriority: 80,
    }
  };
  const cfg={breakWindowStart:"11:00",breakWindowEnd:"14:00",defaultBreakMinutes:30,breakEligibilityHours:0,slotLengthMinutes:30};
  const {breakPlan,strategies}=comparePlans(input,cfg,true);
  assert.equal(strategies.length,3);
  const rows=breakPlan.assignments;
  const key=fingerprint(input,rows);
  assert.equal(key,fingerprint(input,[...rows].reverse()));
  assert.notEqual(key,fingerprint({...input,callOutStaffIds:["a"]},rows));
  assert.notEqual(key,fingerprint({...input,existingAssignments:rows},rows));
  const card:CalendarCard={...planDetails(input,rows),date:"2026-12-15",locationId:"clinic",strategies,
    before:2,required:2,covered:2,fingerprint:key,writesEnabled:true,gaps:[],missing:[],warnings:[]};
  assert.equal(card.breaks,1);
  assert.match(answerCalendarQuestion(card,"Who's on break at noon?")??"",/Staff A/);
  assert.match(answerCalendarQuestion(card,"Who covers C1 at 12:30 PM?")??"",/Staff A/);
  assert.match(answerCalendarQuestion(card,"Why this plan?")??"",/Continuity/);
  assert.match(answerCalendarQuestion(card,"Show naps")??"",/C1/);
  assert.equal(answerCalendarQuestion(card,"Move staff A tomorrow"),null);
  const request=(action:string,date:string)=>POST(new Request("http://localhost/api/ai/calendar",{method:"POST",body:JSON.stringify({action,locationId:"0".repeat(24),date})}));
  process.env.SCHEDULER_AI_AUTONOMOUS_WRITES="false";
  for(const action of ["week","apply","repair"])assert.equal((await request(action,"2026-12-15")).status,403);
  assert.equal((await request("preview","2026-02-30")).status,400);
  assert.equal((await request("unknown","2026-12-15")).status,400);
  console.log("Planner, preview, date validation, follow-up and read-only checks passed.");
}
void verify();
