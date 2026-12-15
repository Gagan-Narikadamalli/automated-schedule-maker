import {createHash} from "node:crypto";
import {NextResponse} from "next/server";
import {requireApiSession,forbiddenResponse,sessionCanAccessLocation,sessionHasAnyRole,SCHEDULE_WRITE_ROLES} from "@/lib/api/auth";
import {connectToDatabase} from "@/lib/db";
import {ScheduleAssignment} from "@/models/ScheduleAssignment";
import {AuditLog} from "@/models/AuditLog";
import {Staff} from "@/models/Staff";
import {buildDaySchedulerInput} from "@/features/scheduler/server/buildDaySchedulerInput";
import {applyFixedNapSessions} from "@/features/scheduler/server/applyFixedNapSessions";
import {getEndTimeForSlot} from "@/features/scheduler/engine/dateUtils";
import {planMove} from "@/features/ai/planMove";
import type {Move} from "@/features/ai/liveCommands";

export async function POST(request:Request){
  const auth=await requireApiSession();
  if(auth.error)return auth.error;
  const {date,locationId,command,confirm}=await request.json().catch(()=>null)??{};
  const fail=(error:string,status=409)=>NextResponse.json({error},{status});
  if(typeof locationId!=="string"||!/^[a-f0-9]{24}$/i.test(locationId)||typeof date!=="string"||
    !/^\d{4}-\d\d-\d\d$/.test(date)||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date||
    !command||!["move","break","swap"].includes(command.type)||
    ![command.from,command.to,command.time,command.client??""].every(x=>typeof x==="string"&&x.length<120))
    return fail("Check the clinic, date, time and names.",400);
  if(!sessionCanAccessLocation(auth.session,locationId)||!sessionHasAnyRole(auth.session,SCHEDULE_WRITE_ROLES)||
     process.env.SCHEDULER_AI_AUTONOMOUS_WRITES?.trim().toLowerCase()!=="true")return forbiddenResponse("AI edits are disabled.");
  try{
    const db=await connectToDatabase();
    const day=await buildDaySchedulerInput(locationId,date);
    const {input}=await applyFixedNapSessions(locationId,date,day.input);
    let plan;
    try{plan=planMove(input,command as Move);}catch(error){return fail((error as Error).message);}
    const {source,other,from,to,time,destTime,label,description}=plan;
    if(command.type==="break"&&(destTime<day.extendedRules.breakWindowStart||destTime>day.extendedRules.breakWindowEnd||
      day.extendedRules.defaultBreakMinutes!==30))return fail("Choose a 30-minute break within the clinic break window.");
    const staffIds=[...new Set([from,to])];
    if(await Staff.countDocuments({_id:{$in:staffIds},locationId,active:true,onHold:{$ne:true}})!==staffIds.length)
      return fail("One of the employees is inactive or on hold.");
    const token=createHash("sha256").update(JSON.stringify([locationId,date,source,other,to,destTime,description])).digest("hex");
    const info={from,to,time,destTime,label,description,token};
    if(!confirm)return NextResponse.json(info);
    if(confirm!==token)return fail("The assignment changed. Request a fresh move.");
    const scope={locationId,date};
    const original={...scope,staffId:from,startTime:time};
    const destination={...scope,staffId:to,startTime:destTime};
    const manual={source:"MANUAL",locked:true,manuallyOverridden:true,note:"Confirmed in live assistant"};
    await db.connection.transaction(async session=>{
      const cell=async (filter:typeof original)=>ScheduleAssignment.findOne(filter).session(session);
      const a=await cell(original),b=await cell(destination);
      if(!a||String(a._id)!==source.id||a.locked||a.manuallyOverridden||a.source==="MANUAL"||
        a.assignmentType!==source.assignmentType||String(a.clientId??"")!==(source.clientId??"")||
        String(b?._id??"")!==(other?.id??"")||b?.locked||b?.manuallyOverridden||b?.source==="MANUAL"||
        b?.assignmentType!==other?.assignmentType||String(b?.clientId??"")!==(other?.clientId??""))throw Error("STALE");
      const before=[a.toObject(),b?.toObject()];
      if(command.type==="swap"){
        const client=a.clientId;
        a.set({...manual,clientId:b.clientId});b.set({...manual,clientId:client});
        await a.save({session});await b.save({session});
      }else{
        if(b)await b.deleteOne({session});
        a.set({...manual,staffId:to,startTime:destTime,endTime:getEndTimeForSlot(destTime)});
        await a.save({session});
      }
      await AuditLog.create([{locationId,userId:auth.session.userId,action:"UPDATE",entityType:"LIVE_MOVE",
        entityId:source.id,summary:date+" · "+description,before,after:info}],{session});
    });
    return NextResponse.json({...info,saved:true});
  }catch(error){
    return fail(error instanceof Error&&error.message==="STALE"?"The calendar changed. Review it and try again.":"I couldn't verify the move. Refresh the calendar before retrying.");
  }
}
