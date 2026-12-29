import assert from "node:assert/strict";
import { pinWorkbookTemplates } from "../src/features/scheduler/engine/pinWorkbookTemplates";
import type { SchedulerInput, SchedulerAssignment } from "../src/features/scheduler/engine/types";

const staff = [
  {id:"staff-a",name:"Staff A",role:"BT" as const,availableSlots:["11:30","12:00","12:30","13:00"]},
  {id:"staff-b",name:"Staff B",role:"BT" as const,availableSlots:["11:30","12:00","12:30","13:00"]},
  {id:"other",name:"Other",role:"BT" as const,availableSlots:["11:30","12:00","12:30","13:00"]},
];
const clients = ["client-a","client-b","new"].map(id=>({id,displayCode:id,requiredSlots:["11:30","12:00","12:30","13:00"],napSlots:[],speechSlots:[],staffRelationships:{}}));
const ref=(priority:1|2,staffId:string,startTime:string,assignmentType:SchedulerAssignment["assignmentType"],clientId?:string):SchedulerAssignment=>({
  id:`${priority}-${staffId}-${startTime}`,staffId,startTime,assignmentType,clientId,
  source:"TEMPLATE",locked:false,note:`Priority ${priority} saved workbook template: Friday.`,
});
const input={
  staff,clients,rules:{maximumClientsPerTechPerDay:3,maximumTechsPerClientPerDay:3,maximumClientStaffConsecutiveHours:4,slotLengthMinutes:30},existingAssignments:[],callOutStaffIds:[],referenceAssignments:[
    ref(1,"staff-a","11:30","BREAK"),
    ref(1,"staff-b","11:30","CLIENT_1_TO_1","client-a"),
    ref(1,"staff-b","12:00","BREAK"),
    ref(1,"staff-b","12:30","CLIENT_1_TO_1","client-a"),
    ref(2,"staff-a","12:00","BREAK"),
    ref(2,"staff-b","11:30","CLIENT_1_TO_1","client-b"),
    ref(2,"other","12:30","CLIENT_1_TO_1","new"),
    ref(2,"other","13:00","BREAK"),
  ],
} as unknown as SchedulerInput;
const outcome=pinWorkbookTemplates(input);
assert.equal(outcome.primaryCount,4);
assert.equal(outcome.secondaryCount,1);
assert.equal(outcome.pinned.filter(x=>x.staffId==="staff-a"&&x.assignmentType.startsWith("BREAK")).length,1);
assert(outcome.pinned.some(x=>x.staffId==="staff-b"&&x.startTime==="11:30"&&x.clientId==="client-a"));
assert(!outcome.pinned.some(x=>x.staffId==="staff-b"&&x.startTime==="11:30"&&x.clientId==="client-b"));
assert(!outcome.pinned.some(x=>x.staffId==="other"&&x.assignmentType.startsWith("BREAK")));
assert(outcome.pinned.some(x=>x.staffId==="other"&&x.clientId==="new"));
console.log("Two-week workbook break priority and primary cell preservation passed.");
