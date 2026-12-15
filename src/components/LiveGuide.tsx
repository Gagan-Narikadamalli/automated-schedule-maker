"use client";
import {useEffect,useRef,useState} from "react";
import {useRouter} from "next/navigation";
import {parseCommand,normalizeName,dateFor,type Move} from "@/features/ai/liveCommands";
import styles from "./LiveGuide.module.css";

type Recognition={
  lang:string;continuous:boolean;interimResults:boolean;
  onresult:(e:{resultIndex:number;results:ArrayLike<{isFinal:boolean;0:{transcript:string}}>})=>void;
  onerror:(e:{error:string})=>void;onend:()=>void;start:()=>void;abort:()=>void;
};
type Scope={date:string;locationId:string};
type Proposal=Scope&{command:Move;from:string;to:string;time:string;destTime:string;description:string;token:string;label:string};
const element=(selector:string)=>document.querySelector<HTMLElement>(selector);
const delay=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
const reduced=()=>window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const assistant=(detail:string)=>window.dispatchEvent(new CustomEvent("sos:assistant",{detail}));
const controls=()=>({
  clinic:document.querySelector<HTMLSelectElement>(".schedule-context-controls select"),
  day:document.querySelector<HTMLInputElement>('.schedule-context-controls input[type="date"]')
});
function current(){
  const {clinic,day}=controls();
  if(!clinic?.value||!day?.value||clinic.value.startsWith("demo-"))return null;
  return {date:day.value,locationId:clinic.value};
}
function ready(){
  return current()&&element('[data-live-busy="false"]')&&!element('dialog[open], [role="dialog"][aria-modal="true"]');
}
async function until(check:()=>unknown){
  for(let i=0;i<100;i++){if(check())return;await delay(100);}
  throw Error("The calendar is still loading. Check the selected clinic and try again.");
}
function cell(id:string,time:string){
  return element('[data-live-staff="'+CSS.escape(id)+'"][data-live-time="'+CSS.escape(time)+'"]');
}
function clearMarks(){
  document.querySelectorAll("[data-live-mark]").forEach(el=>el.removeAttribute("data-live-mark"));
}
function change(field:HTMLInputElement|HTMLSelectElement,value:string){
  const proto=field instanceof HTMLInputElement?HTMLInputElement.prototype:HTMLSelectElement.prototype;
  Object.getOwnPropertyDescriptor(proto,"value")?.set?.call(field,value);
  field.dispatchEvent(new Event("change",{bubbles:true}));
}
async function requestMove(scope:Scope,command:Move,confirm?:string):Promise<Proposal>{
  const res=await fetch("/api/ai/move",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({date:scope.date,locationId:scope.locationId,command,confirm})});
  const result=await res.json();
  if(!res.ok)throw Error(result.error||"The move could not be verified.");
  return {...scope,command,...result};
}

export function LiveGuide(){
  const router=useRouter();
  const [open,setOpen]=useState(false),[text,setText]=useState(""),[busy,setBusy]=useState(false);
  const [status,setStatus]=useState("Say or type a command."),[heard,setHeard]=useState("");
  const [pending,setPending]=useState<Proposal|null>(null);
  const [listening,setListening]=useState(false);
  const recognition=useRef<Recognition|null>(null);
  const pointer=useRef<HTMLDivElement>(null);
  const executing=useRef(false);
  const memory=useRef<Scope|null>(null);
  const submit=useRef<(value:string)=>void>(()=>{});
  const pendingRef=useRef<Proposal|null>(null);
  function proposal(value:Proposal|null){pendingRef.current=value;setPending(value);}
  function stop(){
    const mic=recognition.current;recognition.current=null;
    mic?.abort();setListening(false);setHeard("");
  }
  function close(){
    stop();proposal(null);clearMarks();setOpen(false);setStatus("Say or type a command.");
  }
  function listen(){
    if(recognition.current){stop();return;}
    const api=window as unknown as {SpeechRecognition?:new()=>Recognition;webkitSpeechRecognition?:new()=>Recognition};
    const Speech=api.SpeechRecognition||api.webkitSpeechRecognition;
    if(!Speech){setStatus("Speech recognition is unavailable here. Type a command or use Chrome with microphone access.");return;}
    const mic=new Speech();
    mic.lang="en-US";mic.continuous=true;mic.interimResults=true;
    mic.onresult=e=>{
      if(mic!==recognition.current)return;
      for(let i=e.resultIndex;i<e.results.length;i++){
        const line=e.results[i][0].transcript.trim();
        setHeard(line);
        if(e.results[i].isFinal&&line)submit.current(line);
      }
    };
    mic.onerror=e=>{if(mic===recognition.current)setStatus(e.error==="not-allowed"?"Microphone access denied. Allow it in your browser or type below.":"Voice paused · "+e.error+". Type a command or restart the mic.");};
    mic.onend=()=>{if(recognition.current===mic){recognition.current=null;setListening(false);}};
    try{recognition.current=mic;mic.start();setListening(true);}
    catch{stop();setStatus("Could not start the microphone. You can still type commands.");}
  }
  useEffect(()=>{
    function start(){setOpen(true);}
    function command(event:Event){submit.current((event as CustomEvent<string>).detail);}
    function hide(){if(document.hidden)stop();}
    function showChanges(){
      const before=new Map(Array.from(document.querySelectorAll<HTMLElement>("[data-live-staff]")).map(el=>[el.dataset.liveStaff+"|"+el.dataset.liveTime,el.textContent]));
      const version=element("[data-live-version]")?.dataset.liveVersion;
      if(!version||!before.size)return;
      void until(()=>ready()&&element("[data-live-version]")?.dataset.liveVersion!==version).then(()=>{
        const changed=Array.from(document.querySelectorAll<HTMLElement>("[data-live-staff]")).filter(el=>before.get(el.dataset.liveStaff+"|"+el.dataset.liveTime)!==el.textContent);
        if(!changed.length)return;
        if(!reduced())changed.forEach((el,i)=>el.animate([{outline:"3px solid #089683",opacity:.55},{outline:"2px solid #53daca",opacity:1},{outline:"0 solid transparent",opacity:1}],{duration:1600,delay:Math.min(1300,55*i)}));
        setStatus(changed.length+" visible calendar cells changed.");
      }).catch(()=>{});
    }
    window.addEventListener("sos:watch",showChanges);
    window.addEventListener("sos:command",command);
    window.addEventListener("sos:live",start);
    document.addEventListener("visibilitychange",hide);
    return ()=>{window.removeEventListener("sos:watch",showChanges);window.removeEventListener("sos:command",command);window.removeEventListener("sos:live",start);document.removeEventListener("visibilitychange",hide);recognition.current?.abort();};
  },[]);
  async function point(el:HTMLElement|null,label:string,mark="active"){
    if(!el)throw Error("That item isn't visible on the selected day.");
    el.scrollIntoView({block:"center",inline:"center",behavior:"instant"});
    await delay(35);
    const box=el.getBoundingClientRect();
    const cursor=pointer.current;
    if(cursor){
      cursor.textContent=label;
      cursor.style.opacity="1";
      cursor.style.transform="translate("+Math.min(innerWidth-130,Math.max(4,box.left+box.width*.5))+"px,"+Math.max(2,box.top+box.height*.5)+"px)";
    }
    el.dataset.liveMark=mark;
    if(!reduced())await delay(490);
  }
  async function go(path:string){
    const ctx=current()||memory.current;
    if(ctx)memory.current=ctx;
    const link=element('a[href="'+path+'"]');
    if(location.pathname!==path&&link?.getClientRects().length)await point(link,"Opening");
    const query=ctx&&["/","/attendance","/fixed-events","/overview"].includes(path)?"?"+new URLSearchParams(ctx):"";
    if(location.pathname!==path){
      router.push(path+query);
      await until(()=>location.pathname===path);
    }
    clearMarks();
    if(path==="/")await until(ready);
  }
  async function staffView(){
    await go("/");
    const tab=element('[data-live-view="STAFF"]');
    if(tab?.getAttribute("aria-selected")==="false"){tab.click();await delay(120);}
  }
  async function move(proposed:Proposal){
    await staffView();
    const {date,locationId,from,to,time,destTime,token,command,label}=proposed;
    const same=()=>current()?.date===date&&current()?.locationId===locationId;
    if(!same()||!ready())throw Error("The day or clinic changed. Request the move again.");
    const a=cell(from,time),b=cell(to,destTime);
    if(!a||!b)throw Error("A staff column is missing. Refresh and try again.");
    await point(a,"Checking","source");
    const start=a.getBoundingClientRect();
    const version=element("[data-live-version]")?.dataset.liveVersion;
    if(!same()||!ready())throw Error("Calendar changed. Request the move again.");
    setStatus("Checking both cells and saving…");
    await requestMove(proposed,command,token);
    if(!same()){setStatus("Saved on "+date+". The visible calendar changed.");return;}
    const ghost=document.createElement("div");
    ghost.className=styles.ghost;ghost.textContent=label;
    document.body.append(ghost);
    try{
      b.scrollIntoView({block:"center",inline:"center",behavior:"instant"});
      const end=b.getBoundingClientRect();
      if(!reduced())await ghost.animate([
        {transform:"translate("+start.left+"px,"+start.top+"px)"},
        {transform:"translate("+end.left+"px,"+end.top+"px)"}
      ],{duration:700,easing:"cubic-bezier(.2,.8,.2,1)",fill:"forwards"}).finished;
    }finally{
      ghost.remove();
      window.dispatchEvent(new Event("sos:refresh"));
    }
    await delay(200);
    try{
      await until(()=>ready()&&element("[data-live-version]")?.dataset.liveVersion!==version&&cell(to,destTime)?.dataset.liveKind===(command.type==="break"?"BREAK":"CLIENT_1_TO_1")&&
        (command.type==="break"||cell(to,destTime)?.dataset.liveClient===label));
      await point(cell(to,destTime),"Saved");
      setStatus("Saved · "+proposed.description);
    }catch{setStatus("Move saved. Reload to check the updated grid.");}
  }
  async function run(raw:string){
    const phrase=raw.trim();
    if(!phrase)return;
    if(/^stop[.!]?$/i.test(phrase)){stop();if(!executing.current){proposal(null);clearMarks();setStatus("Stopped.");}return;}
    if(executing.current)return;
    executing.current=true;setBusy(true);setOpen(true);setText("");setHeard(phrase);
    const cmd=parseCommand(phrase),previous=pendingRef.current;
    proposal(null);clearMarks();
    try{
      if(cmd.type==="action"&&["confirm","confirm move","yes confirm"].includes(cmd.action)){
        if(!previous)throw Error("No move is waiting for confirmation.");
        await move(previous);
        return;
      }
      if(cmd.type==="action"&&["cancel","never mind","close","close assistant","close chat"].includes(cmd.action)){
        assistant("close");setStatus("No pending move.");
        if(cmd.action==="close")close();
        return;
      }
      setStatus("Following your request…");
      if(cmd.type==="page"){
        assistant("close");await go(cmd.path);
        const heading=element("main h1")||element("h1");
        if(heading)await point(heading,"Opened");
        setStatus("Opened "+(heading?.textContent||cmd.path));return;
      }
      await go("/");
      if(cmd.type==="view"){
        assistant("close");
        const tab=element('[data-live-view="'+cmd.view+'"]');
        await point(tab,"Open view");tab?.click();
        setStatus(cmd.view==="STAFF"?"Staff calendar":"Client calendar");return;
      }
      if(cmd.type==="date"||cmd.type==="clinic"){
        assistant("close");await staffView();
        const {clinic,day}=controls();
        if(!clinic||!day)throw Error("Open the live calendar first.");
        if(cmd.type==="date"){
          const today=new Intl.DateTimeFormat("sv-SE",{timeZone:"America/New_York"}).format(new Date());
          const value=dateFor(cmd.day,day.value,today);
          if(!Number.isFinite(Date.parse(value))||new Date(value).toISOString().slice(0,10)!==value)throw Error("Check that calendar date.");
          await point(day,"Select date");change(day,value);
        }else{
          const item=Array.from(clinic.options).find(o=>o.text.toLowerCase().includes(cmd.name));
          if(!item)throw Error("Clinic unavailable.");
          await point(clinic,"Select clinic");change(clinic,item.value);
        }
        await delay(160);await until(ready);
        setStatus(clinic.selectedOptions[0]?.text+" · "+day.value);return;
      }
      if(cmd.type==="find"){
        assistant("close");await staffView();
        const name=normalizeName(cmd.name);
        const headers=Array.from(document.querySelectorAll<HTMLElement>("[data-live-person]")).filter(el=>normalizeName(el.dataset.liveName||"")===name);
        if(headers.length>1)throw Error("Multiple staff share that name. Choose a client code and time.");
        const header=headers[0];
        if(cmd.time==="")throw Error("Use a time like 11:30 AM.");
        if(header){
          const selected=cmd.time?cell(header.dataset.livePerson!,cmd.time):header;
          await point(selected,"Selected");setStatus((header.dataset.liveName||"")+" · "+(cmd.time?selected?.textContent||"Free":"Staff column"));return;
        }
        const matches=Array.from(document.querySelectorAll<HTMLElement>("[data-live-client]")).filter(el=>name&&normalizeName(el.dataset.liveClient||"")===name&&(!cmd.time||el.dataset.liveTime===cmd.time));
        if(!matches.length)throw Error("No matching visible staff name or client code.");
        matches.forEach(el=>el.dataset.liveMark="active");
        await point(matches[0],"Found");setStatus(matches.length+" matching blocks.");return;
      }
      if(cmd.type==="action"){
        if(["show workload","show breaks","show naps"].includes(cmd.action)){
          assistant("close");await staffView();
          const el=element(cmd.action==="show workload"?".live-load":".day-pauses");
          if(el instanceof HTMLDetailsElement)el.open=true;
          await point(el,"Review");setStatus("Showing "+cmd.action.slice(5));return;
        }
        if(cmd.action==="undo move")throw Error("Saved moves are protected. Use Manual Mode to edit them.");
        const action=cmd.action==="repair schedule"?"repair":cmd.action==="generate week"?"week":
          cmd.action==="apply schedule"?"apply":cmd.action==="review day"?"inspect":
          cmd.action==="open assistant"||cmd.action==="open chat"?"open":"preview";
        if(action==="preview"){
          await staffView();
          const control=element("[data-live-generate]");
          if(control)await point(control,"Generate");
        }
        assistant(action);
        setStatus(action==="apply"?"Check the assistant for the result or generate a preview first.":"Follow progress in Schedule Assistant.");
        return;
      }
      if(cmd.type==="chat"){
        const send=/^(send|send it|submit)[.!]?$/i.test(phrase);
        if(send&&!element('section[aria-label="Automatic Scheduler AI"] textarea'))throw Error("Open chat and draft a request first.");
        assistant(send?"send":"draft:"+phrase);
        setStatus(send?"Check Schedule Assistant.":"Drafted in chat. Review it, then say “Send” or press Run.");
        return;
      }
      assistant("close");await staffView();
      const scope=current()!;
      setStatus("Checking availability and matching staff…");
      const result=await requestMove(scope,cmd);
      if(current()?.date!==scope.date||current()?.locationId!==scope.locationId)throw Error("The calendar changed. Try again.");
      await point(cell(result.from,result.time),"From","source");
      await point(cell(result.to,result.destTime),"To","target");
      proposal(result);
      setStatus(controls().clinic?.selectedOptions[0]?.text+" · "+scope.date+" · "+result.description+". Saves as a protected edit.");
    }catch(error){
      clearMarks();setStatus(error instanceof Error?error.message:"Could not finish this command.");
    }finally{
      if(pointer.current)pointer.current.style.opacity="0";
      if(!pendingRef.current)setTimeout(()=>{if(!pendingRef.current&&!executing.current)clearMarks();},3000);
      executing.current=false;setBusy(false);
    }
  }
  submit.current=value=>void run(value);
  return <>
    <div ref={pointer} className={styles.pointer} aria-hidden="true"/>
    {!open?<button className={styles.launch} onClick={()=>setOpen(true)} aria-label="Open live voice controls"><Mic/> Live</button>:
    <section aria-label="Live calendar controls" className={styles.dock}>
      <header><b>✦ Live controls</b><span>{listening?"Listening":"Mic off"}</span>
        <button disabled={busy} onClick={close} aria-label="Close live controls">×</button></header>
      {heard&&<div className={styles.heard}>{heard}</div>}
      <div role="status">{status}</div>
      {pending&&<div className={styles.row}>
        <button className={styles.primary} onClick={()=>void run("confirm")}>Confirm move</button>
        <button onClick={()=>void run("cancel")}>Cancel</button>
      </div>}
      <form className={styles.row} onSubmit={e=>{e.preventDefault();void run(text);}}>
        <button type="button" className={listening?styles.recording:styles.primary} aria-pressed={listening} aria-label={listening?"Stop listening":"Start listening"} onClick={listen}>{listening?"Stop":<Mic/>}</button>
        <input disabled={busy} aria-label="Live command" placeholder="Open client schedule…" value={text} onChange={e=>setText(e.target.value)}/>
        <button disabled={busy||!text.trim()}>Go</button>
      </form>
      {!listening&&<small>Voice may use your browser’s online speech service.</small>}
      <details><summary>Voice commands &amp; privacy</summary>
        <p>Try “Open attendance”, “Go to tomorrow”, “Find Alex at noon”, “Move Alex to Sam at 1 PM”, “Swap Alex and Sam at noon”, “Move Alex’s break from noon to 1 PM”, or “AI Generate”. Say “Confirm” or “Cancel” after a move preview.</p>
        <p>Speech recognition may send audio to your browser’s speech service. Use typing for confidential details. Say “Stop” to turn off listening.</p>
      </details>
    </section>}
  </>;
}
function Mic(){return <svg width="18" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v5M8 22h8"/></svg>}
