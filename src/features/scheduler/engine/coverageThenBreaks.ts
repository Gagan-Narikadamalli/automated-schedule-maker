import {generateSchedule, repairCoverageMinimally} from "./generateSchedule";
import {findFixedEventForStaffSlot,placeStaffBreaksAfterCoverage, type PostCoverageBreakRules} from "./placeStaffBreaks";
import type {SchedulerInput, SchedulerAssignment} from "./types";

const preserve = {allowAutomaticOverrides:false,allowProtectedRelocation:false,allowBreakRelocation:false};

export function coverageThenBreaks(input:SchedulerInput,rules:PostCoverageBreakRules,repair=false,
  priority: Parameters<typeof repairCoverageMinimally>[1]=[]) {
  // Temporarily include saved naps in demand to find the caregiver who would
  // actually have covered that client. Never write this provisional plan.
  const clients=input.clients.map(c=>({...c,
    requiredSlots:[...new Set([...c.requiredSlots,...c.napSlots.filter(t=>!c.speechSlots.includes(t))])].sort(),
    napSlots:[],
  }));
  // Remove stale auto links after a fixed event was edited or cancelled.
  // A fresh ID makes the repair persistence layer replace the saved row.
  const existingAssignments=input.existingAssignments.map(a=>{
    if(a.source!=="AUTO"||a.locked||!["BREAK_NAP","BREAK_SPEECH"].includes(a.assignmentType))return a;
    const client=input.clients.find(c=>c.id===a.clientId);
    const times=a.assignmentType==="BREAK_NAP"?client?.napSlots:client?.speechSlots;
    if(times?.includes(a.startTime))return a;
    return {...a,id:"unlinked-"+a.id,clientId:undefined,assignmentType:"BREAK" as const,note:"Staff break"};
  });
  const provisional=repair
    ? repairCoverageMinimally({...input,clients,existingAssignments},priority,preserve)
    : generateSchedule({...input,clients});
  const naps=new Map(input.clients.map(c=>[c.id,new Set(c.napSlots)]));
  const released:SchedulerAssignment[]=[];
  const kept=provisional.assignments.filter(a=>{
    if(a.assignmentType!=="CLIENT_1_TO_1"||!a.clientId||!naps.get(a.clientId)?.has(a.startTime))return true;
    if(a.locked||a.source==="MANUAL")return true;
    released.push(a);
    return false;
  });
  // Recheck real demand before reserving lunch. A provisional nap must
  // never take the last available caregiver away from another client.
  const coverageResult=repairCoverageMinimally({...input,existingAssignments:kept},priority,preserve);
  const assignments=coverageResult.assignments.slice();
  const napBreaks:SchedulerAssignment[]=[];
  for(const a of released){
    const member=input.staff.find(s=>s.id===a.staffId);
    if(!member || rules.breakSchedulingEnabled===false ||
       rules.defaultBreakMinutes!==rules.slotLengthMinutes ||
       member.availableSlots.length*rules.slotLengthMinutes<rules.breakEligibilityHours*60 ||
       a.startTime<rules.breakWindowStart||a.startTime>rules.breakWindowEnd||
       !member.availableSlots.includes(a.startTime)||input.callOutStaffIds.includes(member.id)||
       assignments.some(b=>b.staffId===a.staffId&&(b.startTime===a.startTime||b.assignmentType.startsWith("BREAK"))))continue;
    // Leave the break to the speech-first selector when a free speech
    // opportunity exists for this same caregiver within the allowed window.
    if(member.availableSlots.some(t=>t>=rules.breakWindowStart&&t<=rules.breakWindowEnd&&
        !assignments.some(row=>row.staffId===member.id&&row.startTime===t)&&
        findFixedEventForStaffSlot(member.id,t,assignments,input.clients,rules.slotLengthMinutes)?.assignmentType==="BREAK_SPEECH"))continue;
    const linked:SchedulerAssignment={...a,id:"nap-break-"+a.staffId+"-"+a.startTime,
      assignmentType:"BREAK_NAP",source:"AUTO",locked:false,note:"Break during assigned client's scheduled nap."};
    assignments.push(linked);
    napBreaks.push(linked);
  }
  const breakPlan=placeStaffBreaksAfterCoverage({
    ...input,assignments,rules:{...rules,historicalBreakPriority:input.rules.historicalBreakPriority},
    schedulerRules:input.rules,repairOnly:repair,
  });
  breakPlan.reservedBreaks.unshift(...napBreaks);
  // Older break candidates carry their alignment in a note. Only link
  // an event at its exact time, never the adjacent relief block.
  const linked=new Set(breakPlan.assignments.filter(a=>a.assignmentType.startsWith("BREAK_"))
    .map(a=>a.clientId+"|"+a.startTime));
  for(const a of breakPlan.assignments){
    if(a.assignmentType!=="BREAK"||a.source!=="AUTO"||a.locked)continue;
    const match=a.note?.match(/\[fixed-event:(BREAK_NAP|BREAK_SPEECH):([^:]+):/);
    if(!match)continue;
    const client=input.clients.find(c=>c.id===match[2]);
    const key=match[2]+"|"+a.startTime;
    if(!client||linked.has(key))continue;
    const type=match[1]==="BREAK_NAP"?"BREAK_NAP":"BREAK_SPEECH";
    if(!(type==="BREAK_NAP"?client.napSlots:client.speechSlots).includes(a.startTime))continue;
    if(input.existingAssignments.some(old=>old.id===a.id))a.id="linked-"+a.id;
    a.assignmentType=type;
    a.clientId=client.id;
    linked.add(key);
  }
  return {coverageResult,breakPlan};
}
