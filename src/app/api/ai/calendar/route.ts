import {NextResponse} from "next/server";
import {POST as repair} from "@/app/api/schedule/repair/route";
import {POST as week} from "@/app/api/schedule/generate-range/route";
import {POST as generate} from "@/app/api/schedule/generate/route";
import {workWeek} from "@/features/ai/calendarActions";

export async function POST(request:Request){
  const body=await request.json().catch(()=>null);
  const {action,date,locationId,fingerprint}=body??{};
  if(!["inspect","preview","apply","repair","week"].includes(action)||
    typeof date!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||
    new Date(date).toISOString().slice(0,10)!==date||typeof locationId!=="string"||!/^[a-f0-9]{24}$/i.test(locationId))
    return NextResponse.json({error:"Select a live clinic and a valid date."},{status:400});
  if(!["inspect","preview"].includes(action)&&process.env.SCHEDULER_AI_AUTONOMOUS_WRITES?.trim().toLowerCase()!=="true")
    return NextResponse.json({error:"AI edits are disabled. You can still review the calendar."},{status:403});
  const payload=action==="week"?{locationId,...workWeek(date)}:action==="repair"?{locationId,date,mode:"COVERAGE"}:{locationId,date,assistant:action,fingerprint};
  const handler=action==="week"?week:action==="repair"?repair:generate;
  return handler(new Request(request.url,{method:"POST",body:JSON.stringify(payload)}));
}
