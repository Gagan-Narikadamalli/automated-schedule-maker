export type WindowEntry = {personId:string; personType:string; mode:string; startTime:string; endTime:string};
export function signature(rows:WindowEntry[]){
  return JSON.stringify(rows.map(r=>[r.personType,r.personId,r.mode,r.startTime,r.endTime].join("|")).sort());
}
export function departure(text:string){
  const m=/^(?:please )?([\p{L} .’'-]+?) (?:left|leaves|is leaving|will leave)(?: early)? at (\d{1,2})(?::(\d{2}))?\s*(am|pm)?[.!]?$/iu.exec(text.trim());
  if(!m)return null;
  let h=Number(m[2]);
  const minutes=Number(m[3]||0);
  if(m[4]){
    if(h<1||h>12)return null;
    h=h%12+(m[4].toLowerCase()==="pm"?12:0);
  }
  if(h<8||h>=20||minutes>59)return null;
  return {name:m[1].trim(),startTime:String(h).padStart(2,"0")+":"+(minutes>=30?"30":"00")};
}
