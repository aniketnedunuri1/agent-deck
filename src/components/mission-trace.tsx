import type { Mission, ToolGroup } from "@/lib/missions";
import { taskStates, villageStations } from "./village-state";
import "./mission-trace.css";

const actions:Record<ToolGroup["operation"],string>={
  search:"Search", read:"Read file", edit:"Apply edit", test:"Run tests", shell:"Run shell command",
};

function eventLabel(event:Mission["events"][number]) {
  const {role,text}=event;
  if(role==="QA") {
    const [name,status]=text.split("\n",2);
    if(["passed","failed","skipped"].includes(status))return name+" · "+status;
    return text.startsWith("Browser recheck")?"Browser recheck":"Check update";
  }
  if(event.phase==="start")return role==="Planner"?"Start planning":role==="Reviewer"?"Start review":"Start task";
  if(event.phase==="result"||event.tokens!==undefined||event.cost!==undefined)
    return role==="Planner"?"Plan returned":role==="Reviewer"?"Review returned":"Builder report returned";
  return role==="Planner"?"Planning update":role==="Reviewer"?"Review update":"Task update";
}

export function MissionTrace({mission,role}:{mission:Mission;role:string}) {
  const index=Number(/^Builder ([1-9]\d*)$/.exec(role)?.[1])-1;
  const job=mission.jobs[index];
  const station=!job?villageStations(mission).find(s=>s.role===role):undefined;
  const state=job?job.state==="built"?"Awaiting integration":taskStates(mission)[index]:station?.state;
  const files=job?mission.edits?.[index]??[]:[];
  const groups=mission.traces?.[role];
  const rows:{time:number;label:string;count?:number}[]=(groups??[]).map(g=>({
    time:g.time,label:actions[g.operation],count:g.count,
  }));
  // Older missions have only role events. Never copy prompts or reports into the timeline.
  const retained=job?.state==="done"||job?.state==="built"||(role==="Planner"&&mission.jobs.length>0);
  const events=mission.events.filter((e,i)=>e.role===role&&(retained||i>=(mission.traceStart??0)));
  const start=events.findLastIndex(e=>e.phase==="start");
  if(role==="QA"||!job||(!rows.length&&job.state!=="waiting")) {
    for(const event of events.slice(start<0?0:start)) {
      rows.push({time:event.time,label:eventLabel(event)});
    }
  }
  const recent=rows.reverse().sort((a,b)=>b.time-a.time).slice(0,8);
  return <section className="mission-trace" aria-label={role+" recent activity"}>
    <header><strong>{role}</strong><span data-state={state}>{state??"Unassigned"}</span></header>
    <p>{job?.title??station?.work??"No task assigned"}</p>
    <h4>{groups?.length?"Recent tools":"Recent activity"}</h4>
    {recent.length?<ol aria-live="polite">
      {recent.map(({time,label,count},i)=><li key={time+"-"+i}>
        <time dateTime={new Date(time).toISOString()}>{new Date(time).toLocaleTimeString()}</time>
        <strong>{label}</strong>
        {count!==undefined&&<small>{count} {count===1?"call":"calls"}</small>}
      </li>)}
    </ol>:<p>No tool history available yet.</p>}
    {!!files.length&&<details open>
      <summary>Changed files · {files.length}</summary>
      {files.map(file=><code key={file}>{file}</code>)}
    </details>}
  </section>;
}
