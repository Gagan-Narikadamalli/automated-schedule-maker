export type Move={type:"move"|"swap"|"break";from:string;to:string;time:string;client?:string};
export type Command=Move|{type:"page";path:string}|{type:"view";view:"STAFF"|"CLIENT"}|
  {type:"date";day:string}|{type:"find";name:string;time?:string}|{type:"action";action:string}|
  {type:"clinic";name:string}|{type:"chat";message:string};
export function normalizeName(name:string){
  return name.toLowerCase().replace(/[^\p{L}\d]/gu,"");
}
const pages:Record<string,string>={
  calendar:"/",scheduler:"/","daily schedule":"/",home:"/",attendance:"/attendance","call outs":"/attendance",
  staff:"/staff",employees:"/staff",clients:"/clients",teams:"/teams",settings:"/settings",templates:"/templates",
  naps:"/fixed-events",speech:"/fixed-events","fixed events":"/fixed-events","speech and naps":"/fixed-events",
  overview:"/overview","weekly overview":"/overview",activity:"/activity",supervision:"/supervision",
  "scheduler guide":"/scheduler-guide","schedule preview":"/schedule-preview"
};
export function clockTime(value:string){
  const hours=["zero","one","two","three","four","five","six","seven","eight","nine","ten","eleven","twelve"];
  const t=value.toLowerCase().trim().replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/g,v=>String(hours.indexOf(v)))
    .replace(/ (thirty|30)\b/,":30").replace(/ o['’]?clock/,"").replaceAll(".","").replace(/^noon$/,"12 pm").replace(/\bhalf past (\d+)/,"$1:30");
  const m=/^(\d{1,2})(?::?(00|30))?\s*(am|pm)?$/.exec(t);
  if(!m)return "";
  let hour=Number(m[1]);
  if(m[3]){
    if(hour<1||hour>12)return "";
    hour=hour%12+(m[3]==="pm"?12:0);
  }else if(hour>=1&&hour<=7)hour+=12;
  if(hour<8||hour>=20)return "";
  return String(hour).padStart(2,"0")+":"+(m[2]||"00");
}
export function parseCommand(raw:string):Command{
  const s=raw.trim().toLowerCase().replace(/[.,!?]+$/,"").replace(/^(?:hey scheduler[ ,]+|can you |could you |please )+/,"").replace(/\s+/g," ");
  const target=s.replace(/^(?:take me to|switch to|go to|show me|show|open|pull up|view) (?:the )?/,"").replace(/ page$/,"");
  if(/^(client|staff) (schedule|view|calendar)$/.test(target))return {type:"view",view:target.startsWith("staff")?"STAFF":"CLIENT"};
  if(Object.hasOwn(pages,target)&&s!=="show naps")return {type:"page",path:pages[target]};
  if(/^(livingston|parsippany)( clinic)?$/.test(target))return {type:"clinic",name:target.split(" ")[0]};
  if(/^(today|tomorrow|yesterday|next day|previous day|next week|previous week|(?:next )?(?:mon|tues|wednes|thurs|fri|satur|sun)day|\d{4}-\d\d-\d\d)$/.test(target))
    return {type:"date",day:target};
  if(/^(confirm|confirm move|yes confirm|cancel|stop|never mind|undo move|close assistant|close chat|close|open assistant|open chat|review day|show breaks|show naps|show workload|repair schedule|generate week|apply schedule|ai generate|generate schedule|generate the schedule|generate day)$/.test(s))
    return {type:"action",action:s};
  const br=s.match(/^move (?:the )?(?:break (?:for )?(.+?)|(.+?)(?:'s|’s)? break) from (.+?) to (.+)$/);
  if(br)return {type:"break",from:br[1]||br[2],time:clockTime(br[3]),to:clockTime(br[4])};
  const possessive=s.match(/^move (.+?)(?:'s|’s) (.+?) (?:client|block|assignment) to (.+)$/);
  if(possessive)return {type:"move",from:possessive[1],to:possessive[3],time:clockTime(possessive[2])};
  const block=s.match(/^move (?:the )?(.+?) (?:client|block|assignment) from (.+?) to (.+)$/);
  if(block)return {type:"move",from:block[2],to:block[3],time:clockTime(block[1])};
  const atFirst=s.match(/^(move|swap|transfer) (?:the )?(?:block )?at (.+?) from (.+?) to (.+)$/);
  if(atFirst)return {type:atFirst[1]==="swap"?"swap":"move",from:atFirst[3],to:atFirst[4],time:clockTime(atFirst[2])};
  const move=s.match(/^(?:move|transfer|reassign) (?:(?:client )?(.+?) )?from (.+?) to (.+?) at (.+)$/);
  if(move)return {type:"move",from:move[2],to:move[3],time:clockTime(move[4]),client:/^(?:the )?(?:block|assignment|client)$/.test(move[1])?undefined:move[1]};
  const leading=s.match(/^(?:move|transfer) (.+?) at (.+?) (?:from (.+?) )?to (.+)$/);
  if(leading)return {type:"move",client:leading[1],from:leading[3]||"",to:leading[4],time:clockTime(leading[2])};
  const simple=s.match(/^(?:move|transfer|reassign|swap|switch) (.+?) (?:to|and|with) (.+?) at (.+)$/);
  if(simple)return {type:/^(swap|switch)/.test(s)?"swap":"move",from:simple[1],to:simple[2],time:clockTime(simple[3])};
  const find=s.match(/^(?:find|highlight|select|focus on|show me) (.+?)(?: at (.+))?$/);
  if(find)return {type:"find",name:find[1],time:find[2]?clockTime(find[2]):undefined};
  return {type:"chat",message:raw};
}
export function dateFor(day:string,current:string,today:string){
  if(/^\d{4}-/.test(day))return day;
  const offset:Record<string,number>={today:0,tomorrow:1,yesterday:-1,"next day":1,"previous day":-1,"next week":7,"previous week":-7};
  const d=new Date((["today","tomorrow","yesterday"].includes(day)?today:current)+"T12:00:00Z");
  const weekday=["sunday","monday","tuesday","wednesday","thursday","friday","saturday"].indexOf(day.replace(/^next /,""));
  const delta=(weekday-d.getUTCDay()+7)%7;
  d.setUTCDate(d.getUTCDate()+(offset[day]??(delta||(day.startsWith("next")?7:0))));
  return d.toISOString().slice(0,10);
}
