export type CalendarAction="preview"|"inspect"|"apply"|"week"|"repair";
export type CalendarCard={
  date:string; locationId:string; fingerprint:string|null; writesEnabled:boolean;
  before:number; required:number; covered:number; breaks:number; handoffs:number;
  missing:string[]; gaps:string[]; events:string[]; warnings:string[];
  blocks:Array<{time:string;who:string;client?:string;kind:string;locked:boolean}>;
  strategies:Array<{label:string;gaps:number;missed:number;handoffs:number}>;
};
export function workWeek(date:string){
  const day=new Date(date+"T12:00:00Z");
  day.setUTCDate(day.getUTCDate()-(day.getUTCDay()+6)%7);
  const startDate=day.toISOString().slice(0,10);
  day.setUTCDate(day.getUTCDate()+4);
  return {startDate,endDate:day.toISOString().slice(0,10)};
}
export function calendarIntent(message:string){
  const text=message.toLowerCase().trim().replace(/[.!]+$/,"").replace(/^please /,"");
  if(/^(?:ai generate|(?:generate|build|create|preview|plan)(?: the| a| my)?(?: selected)?(?: day| daily)? schedule|generate (?:the )?(?:selected )?day)$/.test(text))return "preview";
  if(/^(?:show|check|review|inspect|audit) (?:the |my )?(?:calendar|schedule|coverage|gaps|breaks and naps)$/.test(text))return "inspect";
  return null;
}

export function answerCalendarQuestion(card:CalendarCard,question:string){
  const q=question.toLowerCase().trim().replace(/[?.!]+$/,"");
  if(/\b(tomorrow|yesterday|monday|tuesday|wednesday|thursday|friday|week|move|change|add|remove|assign|replace|cancel|give|fix|save|generate|delete|edit|reschedule)\b|\d{4}-\d{2}-/.test(q))return null;
  const prefix=(card.fingerprint?"Proposed day":"Saved schedule")+" · "+card.date+"\n\n";
  if(/^(why (this|that) (plan|schedule)|compare (plans|options)|why this one)$/.test(q)&&card.strategies.length)
    return prefix+"I ranked uncovered blocks first, then missed breaks, then handoffs. Ties keep the earlier option.\n"+card.strategies.map(s=>"- "+s.label+" · "+s.gaps+" gaps, "+s.missed+" missed breaks, "+s.handoffs+" handoffs").join("\n");
  if(/^(?:show |list )?(?:the )?(?:coverage gaps|gaps|uncovered blocks|who is uncovered|what is uncovered)$/.test(q))
    return prefix+(card.gaps.join("\n")||"All required blocks are covered.");
  const time=q.match(/\b(?:at |around )?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/);
  let slot="";
  if(/\bnoon$/.test(q))slot="12:00";
  if(time){
    let hour=Number(time[1]);
    const minute=Number(time[2]??0);
    if(time[3]&&(hour>12||hour<1)||minute>59||hour>23)return null;
    if(time[3])hour=hour%12+(time[3]==="pm"?12:0);
    else if(hour<8)return null;
    slot=String(hour).padStart(2,"0")+(minute>=30?":30":":00");
  }
  const stem=q.replace(/\s+(?:(?:at|around) )?(?:noon|\d{1,2}(?::\d\d)?\s*(?:am|pm)?)$/,"");
  if(/^(?:who(?: is|’s|'s) on break|show (?:the |staff )?breaks|breaks|what about breaks)$/.test(stem)){
    const rows=card.blocks.filter(b=>b.kind.startsWith("BREAK")&&(!slot||slot===b.time));
    return prefix+(rows.map(b=>"- "+b.time+" · "+b.who+(b.client?" · "+b.client:"")).join("\n")||"No scheduled breaks"+(slot?" at "+slot:"")+".");
  }
  if(/^(?:show |what about |list )?(?:the )?(?:naps|speech|events|speech sessions)$/.test(stem)){
    const events=card.events.filter(e=>(!slot||e.startsWith(slot))&&(stem.endsWith("events")||e.endsWith(stem.includes("nap")?"Nap":"Speech")));
    return prefix+(events.join("\n")||"No matching events.");
  }
  const person=stem.match(/^(?:show assignments for|who covers|who is covering|show schedule for) (.+)$/);
  if(person){
    const rows=card.blocks.filter(b=>(!slot||b.time===slot)&&[b.who,b.client].some(n=>n?.toLowerCase()===person[1]));
    if(rows.length)return prefix+rows.map(b=>"- "+b.time+" · "+b.who+" · "+(b.client??"")+" "+b.kind.replaceAll("_"," ")).join("\n");
  }
  return null;
}
