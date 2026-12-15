import assert from "node:assert/strict";
import {parseCommand,clockTime,dateFor,type Move} from "../src/features/ai/liveCommands";
import {planMove} from "../src/features/ai/planMove";
import type {SchedulerInput,SchedulerAssignment} from "../src/features/scheduler/engine/types";

assert.deepEqual(parseCommand("Open client schedule."),{type:"view",view:"CLIENT"});
assert.deepEqual(parseCommand("Please open attendance"),{type:"page",path:"/attendance"});
assert.deepEqual(parseCommand("Go to tomorrow"),{type:"date",day:"tomorrow"});
assert.equal(dateFor("tomorrow","2026-11-01","2026-12-31"),"2027-01-01");
assert.equal(clockTime("one thirty p.m."),"13:30");
assert.equal(clockTime("half past eleven"),"11:30");
assert.equal(clockTime("1:45"),"");
assert.equal(parseCommand("Do not swap Alex and Blair at noon").type,"chat");
assert.equal(parseCommand("Move Alex’s break from noon to 1 PM").type,"break");
const work:SchedulerAssignment={id:"src",staffId:"a",clientId:"c",startTime:"12:00",assignmentType:"CLIENT_1_TO_1",source:"AUTO",locked:false};
const input:SchedulerInput={
  staff:["Alex Test","Blair Test"].map((name,i)=>({name,id:i?"b":"a",role:"BT",serviceSetting:"IN_CENTER",availableSlots:["12:00","13:00"]})),
  clients:["C1","C2"].map((displayCode,i)=>({id:i?"d":"c",displayCode,requiredSlots:["12:00"],speechSlots:[],napSlots:[],staffRelationships:{},supportLevel:"ONE_TO_ONE",serviceSetting:"IN_CENTER"})),
  existingAssignments:[work],referenceAssignments:[],callOutStaffIds:[],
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
const move=parseCommand("Move C1 from Alex to Blair at noon") as Move;
assert.equal(planMove(input,move).to,"b");
assert.equal(planMove(input,parseCommand("Move Alex to Blair at twelve pm") as Move).label,"C1");
assert.equal(planMove(input,parseCommand("Move C1 at noon to Blair") as Move).from,"a");
const filled={...input,existingAssignments:[work,{...work,id:"dest",staffId:"b",clientId:"d"}]};
assert.throws(()=>planMove(filled,move),/occupied/);
assert.equal(planMove(filled,parseCommand("Swap Alex and Blair at noon") as Move).other?.clientId,"d");
assert.throws(()=>planMove({...input,existingAssignments:[{...work,locked:true}]},move),/protected/);
assert.throws(()=>planMove({...input,callOutStaffIds:["b"]},move),/call-out/);
assert.throws(()=>planMove({...input,staff:[...input.staff,{...input.staff[0],id:"z",name:"Alex Other"}]},move),/one employee/);
assert.throws(()=>planMove(input,{...move,client:"C2"}),/source/);
const rest={...input,existingAssignments:[{...work,assignmentType:"BREAK" as const,clientId:undefined}]};
assert.equal(planMove(rest,parseCommand("Move Alex’s break from noon to 1 PM") as Move).destTime,"13:00");
console.log("Live commands, dates, moves, swaps, breaks, conflicts and ambiguity checks passed.");
