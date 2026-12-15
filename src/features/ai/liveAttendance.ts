import { GET, PUT } from "@/app/api/attendance-overrides/route";
import { departure, type WindowEntry } from "@/features/attendance/live";
import { connectToDatabase } from "@/lib/db";
import { Staff } from "@/models/Staff";
import { NextResponse } from "next/server";

export async function updateAbsence(locationId:string,date:string,staffId:string,startTime:string|null,endTime="20:00"){
  const url="http://internal/api/attendance-overrides?"+new URLSearchParams({locationId,date});
  const current=await GET(new Request(url));
  if(!current.ok)return {ok:false,error:"Unable to read live attendance."};
  const previous:WindowEntry[]=(await current.json()).overrides.filter((r:WindowEntry)=>r.personType==="staff");
  const existing=previous.find(r=>r.personId===staffId);
  if(!startTime && existing?.mode!=="OUT")return {ok:true,removed:false,message:"No absence recorded."};
  const overrides=previous.filter(r=>r.personId!==staffId);
  if(startTime)overrides.push({personId:staffId,personType:"staff",mode:"OUT",startTime,endTime});
  const response=await PUT(new Request(url,{method:"PUT",body:JSON.stringify({locationId,date,personType:"staff",previous,overrides})}));
  const result=await response.json();
  return {ok:response.ok,removed:response.ok&&!startTime,message:result.message,error:result.error,repaired:result.repaired};
}

export async function attendanceCommand(message:string,locationId:string,date:string,enabled:boolean){
  const early=departure(message);
  const out=/^(?:please )?([\p{L} .’'-]+?) (?:called out|is out all day)[.!]?$/iu.exec(message);
  if(!early&&!out)return null;
  const respond=(reply:string,changed=false)=>NextResponse.json({reply,changed,effectiveDate:date,
    mode:enabled?"AUTONOMOUS":"READ_ONLY",toolsUsed:changed?["staff_call_out"]:[],writeToolsUsed:changed?["staff_call_out"]:[]});
  if(!enabled)return respond("Assistant writes are disabled. Save this change in Attendance to repair coverage.");
  const name=(early?.name??out![1]).trim().toLowerCase();
  await connectToDatabase();
  const matches=(await Staff.find({locationId,active:true}).select("_id fullName").lean())
    .filter(row=>String(row.fullName).trim().toLowerCase()===name);
  if(matches.length!==1)return respond("I need one exact active staff name at this clinic. No changes saved.");
  const start=early?.startTime??"08:00";
  const result=await updateAbsence(locationId,date,String(matches[0]._id),start);
  if(!result.ok)return respond(result.error||"Attendance could not be changed.");
  return respond(matches[0].fullName+" · "+date+" · away "+start+"–20:00. "+result.message,true);
}
