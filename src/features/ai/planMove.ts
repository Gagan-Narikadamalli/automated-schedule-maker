import {normalizeName,type Move} from "./liveCommands";
import {canAssignStaffToClient} from "../scheduler/engine/constraints";
import type {SchedulerInput,SchedulerAssignment} from "../scheduler/engine/types";

export function planMove(input:SchedulerInput,command:Move){
  const {time,type}=command;
  const clock=/^(0[89]|1\d):(00|30)$/;
  if(!clock.test(time)||type==="break"&&!clock.test(command.to))throw Error("Use a half-hour start between 8 AM and 7:30 PM.");
  const staff=(name:string)=>{
    const key=normalizeName(name);
    const matches=input.staff.filter(s=>normalizeName(s.name)===key||normalizeName(s.name.split(" ")[0])===key);
    if(matches.length>1)throw Error("More than one employee matches. Use their full name.");
    return matches[0];
  };
  const rows=input.existingAssignments;
  const clientCode=(a:SchedulerAssignment)=>input.clients.find(c=>c.id===a.clientId)?.displayCode||"";
  if(!command.from&&!command.client)throw Error("Specify a source employee or client.");
  const from=command.from?staff(command.from):undefined;
  if(command.from&&!from&&(command.client||type!=="move"))throw Error("No active staff member matches that name.");
  if(from&&!command.client&&type==="move"&&rows.some(a=>a.startTime===time&&normalizeName(clientCode(a))===normalizeName(command.from)&&a.staffId!==from.id))
    throw Error("This matches both staff and a client. Specify the client code and both staff names.");
  const code=normalizeName(command.client||(!from?command.from:""));
  const candidates=rows.filter(a=>a.startTime===time&&(from?a.staffId===from.id:!command.from||!command.client)&&
    (!code||normalizeName(clientCode(a))===code));
  if(candidates.length!==1)throw Error("I couldn't identify one source block. Use the staff name, client code and time.");
  const source=candidates[0];
  const origin=input.staff.find(s=>s.id===source.staffId);
  const target=type==="break"?origin:staff(command.to);
  if(!origin||!target)throw Error("Use an active staff name from this clinic.");
  const destTime=type==="break"?command.to:time;
  if(origin.id===target.id&&destTime===time)throw Error("Choose a different destination.");
  const other=rows.find(a=>a.staffId===target.id&&a.startTime===destTime);
  if(source.locked||other?.locked||source.source==="MANUAL"||other?.source==="MANUAL")throw Error("A block is protected. Review it in Manual Mode.");
  if(type!=="swap"&&other&&other.assignmentType!=="OPEN")throw Error("That cell is occupied. Choose a free employee or request a swap.");
  if(type==="swap"&&other?.assignmentType!=="CLIENT_1_TO_1")throw Error("Swap requires two client assignments.");
  if(type==="break"){
    if(source.assignmentType!=="BREAK")throw Error("Only standalone breaks can change time. Linked events stay together.");
    if(!target.availableSlots.includes(destTime)||input.callOutStaffIds.includes(target.id))throw Error("This employee is unavailable at that time.");
  }else if(source.assignmentType!=="CLIENT_1_TO_1")throw Error("Select a 1:1 client assignment.");
  const remaining=rows.filter(a=>a!==source&&a!==other);
  const check=(a:SchedulerAssignment,member:typeof target)=>{
    const client=input.clients.find(c=>c.id===a.clientId);
    if(!client?.requiredSlots.includes(time))throw Error("That client does not need coverage at this time.");
    const result=canAssignStaffToClient({staffMember:member,client,startTime:time,assignments:remaining,
      rules:input.rules,callOutStaffIds:new Set(input.callOutStaffIds)});
    if(!result.allowed)throw Error(result.reason||"This assignment violates a scheduling rule.");
  };
  if(type!=="break")check(source,target);
  if(type==="swap"&&other)check(other,origin);
  const label=type==="break"?"Break":clientCode(source);
  return {source,other,from:origin.id,to:target.id,time,destTime,label,
    description:type==="break"?origin.name+" · Break "+time+" to "+destTime:
      type==="swap"&&other?"Swap "+origin.name+" ("+label+") and "+target.name+" ("+clientCode(other)+") at "+time:
      "Move "+label+" from "+origin.name+" to "+target.name+" at "+time};
}
