import type {SchedulerAssignment,SchedulerInput} from "./types";
import type {PostCoverageBreakRules} from "./placeStaffBreaks";
export function validateFinalPlan(input:SchedulerInput,rows:SchedulerAssignment[],rules:PostCoverageBreakRules):string[] {
  const staff=new Map(input.staff.map(x=>[x.id,x])),clients=new Map(input.clients.map(x=>[x.id,x]));
  const staffSlots=new Set<string>(),clientSlots=new Set<string>(),breaks=new Map<string,number>(),hours=new Map<string,number>();
  const problems=new Set<string>();
  for(const row of rows){
    const key=row.staffId+"|"+row.startTime;
    if(staffSlots.has(key))problems.add("Staff double booking.");
    staffSlots.add(key);
    const s=staff.get(row.staffId),c=row.clientId?clients.get(row.clientId):undefined;
    if(row.assignmentType==="CLIENT_1_TO_1"){
      if(!s||!s.availableSlots.includes(row.startTime)||input.callOutStaffIds.includes(row.staffId))problems.add("Coverage conflicts with staff availability.");
      if(!c?.requiredSlots.includes(row.startTime))problems.add("Coverage conflicts with client attendance or a fixed event.");
      const ck=row.clientId+"|"+row.startTime;
      if(clientSlots.has(ck))problems.add("Client double booking.");
      clientSlots.add(ck);
      if(c?.staffRelationships[row.staffId]==="HARD_RESTRICTION")problems.add("Restricted staff/client pair.");
      if(s?.serviceSetting&&c?.serviceSetting&&s.serviceSetting!=="BOTH"&&c.serviceSetting!=="BOTH"&&s.serviceSetting!==c.serviceSetting)problems.add("Incompatible service setting.");
      hours.set(row.staffId,(hours.get(row.staffId)??0)+rules.slotLengthMinutes/60);
    } else if(row.assignmentType.startsWith("BREAK")){
      breaks.set(row.staffId,(breaks.get(row.staffId)??0)+1);
      if(!s?.availableSlots.includes(row.startTime)||input.callOutStaffIds.includes(row.staffId))problems.add("Break conflicts with staff availability.");
      if(row.startTime<rules.breakWindowStart||row.startTime>rules.breakWindowEnd)problems.add("Break outside configured window.");
      if(row.assignmentType==="BREAK_NAP"&&!c?.napSlots.includes(row.startTime))problems.add("Break/Nap does not match actual nap.");
      if(row.assignmentType==="BREAK_SPEECH"&&!c?.speechSlots.includes(row.startTime))problems.add("Break/Speech does not match fixed speech.");
    }
  }
  for(const [id,count] of breaks)if(count>Math.ceil(rules.defaultBreakMinutes/rules.slotLengthMinutes)&&id)problems.add("Duplicate required break.");
  for(const [id,n] of hours){const s=staff.get(id);if(s?.maximumDailyHours!==undefined&&n>s.maximumDailyHours)problems.add("Daily staff hour limit exceeded.");if(s?.maximumWeeklyHours!==undefined&&n+(s.scheduledWeeklyClientHoursBeforeDate??0)>s.maximumWeeklyHours)problems.add("Weekly staff hour limit exceeded.");}
  for(const old of input.existingAssignments.filter(a=>a.locked||a.source==="MANUAL"))if(!rows.some(a=>a.id===old.id&&a.staffId===old.staffId&&a.clientId===old.clientId&&a.startTime===old.startTime&&a.assignmentType===old.assignmentType))problems.add("Protected assignment changed.");
  return [...problems];
}
