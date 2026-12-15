import {useState} from "react";
import type {CalendarCard} from "@/features/ai/calendarActions";
import styles from "./ScheduleAssistant.module.css";

export function CalendarResult({card,active,onApply}:{card:CalendarCard;active:boolean;onApply:()=>void}){
  const [filter,setFilter]=useState("");
  const blocks=card.blocks.map(b=>[b.time,b.who,b.kind==="CLIENT_1_TO_1"?"1:1":b.kind.replaceAll("_"," ").toLowerCase(),b.client,b.locked?"locked":""].filter(Boolean).join(" · "));
  const issues=[...card.gaps,...card.missing.map(name=>name+" · Break needed"),...card.warnings];
  return <section className={styles.calendarResult}>
    <div className={styles.metrics}>{[[card.covered+"/"+card.required,"Covered"],[card.breaks,"Break blocks"],[card.handoffs,"Handoffs"]].map(([value,label])=><div key={label}><b>{value}</b>{label}</div>)}</div>
    {card.strategies.length>0&&<details><summary>Compare plans</summary>
      {card.strategies.map(s=><p key={s.label}><b>{s.label}</b> · {s.gaps} gaps · {s.missed} missed breaks · {s.handoffs} handoffs</p>)}
    </details>}
    {issues.length>0&&<details open><summary>Needs review ({issues.length})</summary><div>{issues.map((s,i)=><p key={i}>{s}</p>)}</div></details>}
    <details><summary>Breaks, naps &amp; speech</summary>
      <div>{[...card.events,...blocks.filter((_,i)=>card.blocks[i].kind.startsWith("BREAK"))].sort().map((s,i)=><p key={i}>{s}</p>)}
      {!card.events.length&&!card.breaks&&<p>No events or breaks scheduled.</p>}</div>
    </details>
    <details><summary>Assignments ({blocks.length})</summary>
      <input aria-label="Filter assignments" placeholder="Staff, client or time" value={filter} onChange={event=>setFilter(event.target.value)}/>
      <div>{blocks.filter(s=>s.toLowerCase().includes(filter.trim().toLowerCase())).map((s,i)=><p key={i}>{s}</p>)}</div>
    </details>
    {card.fingerprint&&active&&(card.writesEnabled?<button className={styles.generateDayButton} onClick={onApply}>Apply schedule for {card.date}</button>:<p>AI edits are disabled.</p>)}
  </section>;
}
