import {planQuality,compareQuality} from "../scheduler/engine/planQuality";
import { createHash } from "node:crypto";
import { coverageThenBreaks } from "../scheduler/engine/coverageThenBreaks";
import type { PostCoverageBreakRules } from "../scheduler/engine/placeStaffBreaks";
import type { SchedulerAssignment, SchedulerInput } from "../scheduler/engine/types";

export function planDetails(input:SchedulerInput, rows:SchedulerAssignment[]){
  const staff=new Map(input.staff.map(p=>[p.id,p.name]));
  const clients=new Map(input.clients.map(c=>[c.id,c.displayCode]));
  const last=new Map<string,string>();
  let handoffs=0;
  const blocks=rows.slice().sort((a,b)=>a.startTime.localeCompare(b.startTime)||a.staffId.localeCompare(b.staffId)).map(a=>{
    const who=staff.get(a.staffId)??"Staff";
    const client=a.clientId?clients.get(a.clientId):undefined;
    if(a.assignmentType==="CLIENT_1_TO_1"&&a.clientId){
      if(last.has(a.clientId)&&last.get(a.clientId)!==a.staffId)handoffs++;
      last.set(a.clientId,a.staffId);
    }
    return {time:a.startTime,who,client,kind:a.assignmentType,locked:a.locked};
  });
  const events=input.clients.flatMap(c=>[
    ...c.napSlots.map(time=>time+" · "+c.displayCode+" · Nap"),
    ...c.speechSlots.map(time=>time+" · "+c.displayCode+" · Speech")
  ]).sort();
  return {blocks,events,handoffs,breaks:blocks.filter(b=>b.kind.startsWith("BREAK")).length};
}

export function fingerprint(input:SchedulerInput, rows:SchedulerAssignment[]){
  const keys=(list:SchedulerAssignment[])=>list.map(a=>[a.startTime,a.staffId,a.clientId,a.assignmentType,a.source,a.locked].join("|")).sort();
  return createHash("sha256").update(JSON.stringify([
    keys(input.existingAssignments),keys(rows),
    input.clients.map(c=>[c.id,c.displayCode,c.requiredSlots,c.napSlots,c.speechSlots]).sort(),
    input.staff.map(s=>[s.id,s.name,s.availableSlots]).sort(),input.callOutStaffIds.slice().sort()
  ])).digest("hex");
}

export function comparePlans(input:SchedulerInput,settings:PostCoverageBreakRules,compare:boolean){
  const variants=[{label:"Clinic rules",rules:input.rules}];
  if(compare)variants.push(
    {label:"Continuity",rules:{...input.rules,continuityPriority:input.rules.continuityPriority*3,clientHandoffPenaltyPriority:input.rules.clientHandoffPenaltyPriority*2}},
    {label:"Workload balance",rules:{...input.rules,workloadBalancePriority:input.rules.workloadBalancePriority*3,staffScheduleCompactnessPriority:input.rules.staffScheduleCompactnessPriority*2}}
  );
  const trials=variants.map(({label,rules})=>{
    const plan=coverageThenBreaks({...input,rules},settings);
    const rows=plan.breakPlan.assignments;
    const covered=new Set(rows.filter(a=>a.assignmentType==="CLIENT_1_TO_1").map(a=>a.clientId+"|"+a.startTime));
    const gaps=input.clients.reduce((n,c)=>n+c.requiredSlots.filter(t=>!covered.has(c.id+"|"+t)).length,0);
    const handoffs=planDetails(input,rows).handoffs;
    const missed=plan.breakPlan.unplacedBreakStaffIds.length;
    return {label,plan,gaps,missed,handoffs,...planQuality(input,rows,settings)};
  });
  trials.sort(compareQuality);
  return {...trials[0].plan,strategies:trials.filter(t=>!t.violations.length).map(({label,gaps,missed,handoffs})=>({label,gaps,missed,handoffs}))};
}
