import assert from "node:assert/strict";
import {planStrictTemplateDay} from "../src/features/scheduler/engine/strictTemplatePlan";
import {comparePlans,planDetails} from "../src/features/ai/calendarPlanner";
import {validateFinalPlan} from "../src/features/scheduler/engine/validateFinalPlan";
import type {SchedulerInput,SchedulerRules,SchedulerAssignment} from "../src/features/scheduler/engine/types";
const rules:SchedulerRules={maximumClientsPerTechPerDay:3,maximumTechsPerClientPerDay:4,minimumClientStaffAssignmentMinutes:30,maximumClientStaffConsecutiveHours:4,preventSameStaffClientRepeatSameDay:false,allowSameStaffClientRepeatForCoverageException:true,preferSameTeam:true,preferStaffContinuity:true,slotLengthMinutes:30,preferredStaffPriority:100,sameTeamPriority:40,continuityPriority:200,rotationPriority:60,workloadBalancePriority:10,clientHandoffPenaltyPriority:200,staffScheduleCompactnessPriority:8,minimalFixAllowProtectedRelocation:false,minimalFixAllowBreakRelocation:false,preserveManualOverrides:true,scheduleStabilityPriority:140,weekdayTemplatePriority:75,weeklyHoursPriority:12,btCoveragePriority:500,internCoveragePriority:300,managerCoveragePriority:125,bcbaCoveragePriority:25,otherCoveragePriority:5,autoUseWeekdayTemplate:true,autoUsePreviousWeekdaySchedule:false};
const settings={breakWindowStart:"11:00",breakWindowEnd:"14:00",defaultBreakMinutes:30,breakEligibilityHours:4,slotLengthMinutes:30};
const times=Array.from({length:16},(_,i)=>String(8+Math.floor(i/2)).padStart(2,"0")+":"+(i%2?"30":"00"));
const ref=(s:string,c:string,t:string,p=1):SchedulerAssignment=>({id:[s,c,t,p].join("-"),source:"TEMPLATE",locked:false,assignmentType:"CLIENT_1_TO_1",staffId:s,clientId:c,startTime:t,note:"Priority "+p+" saved workbook template: synthetic Thursday"});
const input:SchedulerInput={rules,existingAssignments:[],callOutStaffIds:[],staff:Array.from({length:26},(_,i)=>({id:"s"+i,name:"Staff "+i,role:i<23?"BT":i===23?"INTERN":i===24?"BCBA":"DIRECTOR",availableSlots:times,maximumWeeklyHours:40})),clients:Array.from({length:20},(_,i)=>({id:"c"+i,displayCode:"C"+i,requiredSlots:times.slice(0,8),napSlots:[],speechSlots:[],staffRelationships:{}})),referenceAssignments:[]};
for(let c=0;c<20;c++)for(const t of times.slice(0,8))input.referenceAssignments.push(ref("s"+c,"c"+c,t));
input.referenceAssignments.push(ref("s25","c2","10:00",2));
const before=comparePlans(input,settings,false);
const improved=planStrictTemplateDay(input,settings);
const rows=improved.breakPlan.assignments;
assert.equal(improved.pinning.primaryCount,160);
assert.equal(improved.pinning.secondaryCount,0);
assert.equal(rows.filter(a=>a.source==="AUTO"&&!a.locked&&a.assignmentType==="CLIENT_1_TO_1").length,160);
for(const r of input.referenceAssignments.filter(a=>a.note?.startsWith("Priority 1")))assert(rows.some(a=>a.staffId===r.staffId&&a.clientId===r.clientId&&a.startTime===r.startTime));
assert.deepEqual(validateFinalPlan(input,rows,settings),[]);
const metric=(r:SchedulerAssignment[])=>({coverage:r.filter(a=>a.assignmentType==="CLIENT_1_TO_1").length,matched:input.referenceAssignments.filter(a=>a.note?.startsWith("Priority 1")&&r.some(x=>x.staffId===a.staffId&&x.clientId===a.clientId&&x.startTime===a.startTime)).length,handoffs:planDetails(input,r).handoffs,breaks:planDetails(input,r).breaks});
console.log("20-client / 26-staff synthetic comparison",JSON.stringify({previous:metric(before.breakPlan.assignments),improved:metric(rows)}));
// Protected manual assignments and secondary template on an otherwise uncovered client/time.
const tiny:SchedulerInput={...input,staff:input.staff.slice(0,3),clients:input.clients.slice(0,2).map(c=>({...c,requiredSlots:["09:00","09:30"]})),referenceAssignments:[ref("s0","c0","09:00"),ref("s1","c0","09:30",2),ref("s2","c0","09:00",2)],existingAssignments:[]};
const result=planStrictTemplateDay(tiny,{...settings,breakEligibilityHours:20}).breakPlan.assignments;
assert(result.some(r=>r.staffId==="s0"&&r.clientId==="c0"&&r.startTime==="09:00"));
assert(result.some(r=>r.staffId==="s1"&&r.clientId==="c0"&&r.startTime==="09:30"));
assert(!result.some(r=>r.staffId==="s2"&&r.clientId==="c0"&&r.startTime==="09:00"));
console.log("Strict template and final plan validation passed.");

import {otherWeekDates} from "../src/features/scheduler/server/buildDaySchedulerInput";
import {coverageThenBreaks} from "../src/features/scheduler/engine/coverageThenBreaks";
import {compareQuality,planQuality} from "../src/features/scheduler/engine/planQuality";
import {canAssignStaffToClient} from "../src/features/scheduler/engine/constraints";
assert.deepEqual(otherWeekDates("2026-12-31"),{$gte:"2026-12-28",$lt:"2027-01-04",$ne:"2026-12-31"});
const afternoon=times.filter(t=>t>="12:30"&&t<"15:30");
const thursday:SchedulerInput={...input,staff:input.staff.slice(0,2),clients:[{...input.clients[0],requiredSlots:afternoon}],referenceAssignments:afternoon.map(t=>ref("s0","c0",t))};
const strict=planStrictTemplateDay(thursday,settings);
assert.equal(strict.pinning.primaryCount,6);
assert.equal(strict.breakPlan.assignments.filter(a=>a.staffId==="s0"&&a.clientId==="c0").length,6);
const limited={...thursday,clients:[{...thursday.clients[0],maxConsecutiveBlocksWithSameStaff:2}]};
assert(validateFinalPlan(limited,strict.breakPlan.assignments,settings).some(m=>m.includes("rotation")));
for(const budget of [{maximumDailyHours:0.25},{maximumWeeklyHours:40,scheduledWeeklyClientHoursBeforeDate:39.75}]){
 assert(!canAssignStaffToClient({staffMember:{...thursday.staff[0],...budget},client:thursday.clients[0],startTime:"12:30",assignments:[],callOutStaffIds:new Set(),rules}).allowed);
}
const eventInput:SchedulerInput={...thursday,staff:thursday.staff.slice(0,1),clients:[{...thursday.clients[0],requiredSlots:["11:30","12:30","13:30"],speechSlots:["12:00"],napSlots:["13:00"]}],referenceAssignments:[]};
const events=coverageThenBreaks(eventInput,settings).breakPlan.assignments;
assert.deepEqual(events.filter(a=>a.assignmentType.startsWith("BREAK")).map(a=>[a.assignmentType,a.startTime]),[["BREAK_SPEECH","12:00"]]);
const valid={...planQuality(thursday,strict.breakPlan.assignments,settings),gaps:0,handoffs:0,missed:0};
assert(compareQuality({...valid,gaps:1},{...valid,violations:["double booking"]})<0);
assert(compareQuality(valid,{...valid,roles:[1,0,0,0,0],preference:10000})<0);
const relief=["BT","INTERN","OFFICE_MANAGER","BCBA","DIRECTOR"] as const;
for(let i=0;i<relief.length;i++){
 const people=relief.slice(i).map(role=>({...input.staff[0],id:role,name:role,role,availableSlots:["09:00"]}));
 const plan=planStrictTemplateDay({...tiny,referenceAssignments:[],staff:people.reverse(),clients:[{...tiny.clients[0],requiredSlots:["09:00"]}]},settings);
 assert.equal(plan.breakPlan.assignments.find(a=>a.assignmentType==="CLIENT_1_TO_1")?.staffId,relief[i]);
}
const repairInput={...tiny,referenceAssignments:[],existingAssignments:tiny.referenceAssignments.slice(0,2).map(a=>({...a,source:"AUTO" as const}))};
const repaired=coverageThenBreaks(repairInput,{...settings,breakEligibilityHours:20},true).breakPlan.assignments;
const changes=repairInput.existingAssignments.filter(a=>!repaired.some(r=>r.id===a.id&&r.startTime===a.startTime&&r.staffId===a.staffId&&r.clientId===a.clientId)).length;
assert.equal(changes,0);
console.log("Thursday 6/6, speech priority, weekly limits, role escalation and repair passed", {changes});
import {moveColumn} from "../src/features/scheduler/engine/columnOrder";
const move=moveColumn(3,0,2);
assert.deepEqual(move.apply(["a","b","c","scratch"]),["b","c","a","scratch"]);
assert.deepEqual([0,1,2,3].map(move.index),[2,0,1,3]);
