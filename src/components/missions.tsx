"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Check, ChevronRight, FolderOpen, Map as MapIcon, Plus, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";
import { Select,SelectContent,SelectItem,SelectTrigger,SelectValue } from "./ui/select";
import { activeMission,missionLabels,type Mission } from "@/lib/missions";
import { reviewModes,teamAgents, type ReviewMode } from "@/lib/teams";
import { agentInfo,type AgentId } from "@/lib/types";
import { act, desktop, shortPath } from "@/lib/client";
import { resolveMode } from "../../scripts/qa-plan.mjs";
import { Companion } from "./party";
import { ProjectMemory } from "./project-memory";
import { Results } from "./verification-report";
import "./missions.css";

type Summary=Pick<Mission,"id"|"status"|"goal"|"branch">&{questions?:string[]};
async function request(body?:object,id?:string) {
  const res=await fetch("/api/missions"+(id?"?id="+encodeURIComponent(id):""),{
    headers:{"x-agent-deck":"1","content-type":"application/json"},
    ...(body?{method:"POST",body:JSON.stringify(body)}:{})
  });
  const result=await res.json().catch(()=>null);
  if(!res.ok) throw Error(result?.error||"Missions require the local desktop server.");
  return result;
}

type Post = {
  id:string; author:string; time:number; kind:string; text:string; replyTo?:string;
};
const postKinds={note:"Note",decision:"Decision",contract:"Contract",question:"Question",warning:"Warning"};

function MissionBoard({mission,posts,update,linked}:{linked:boolean;mission:Mission;posts:Post[];update:(posts:Post[])=>void}) {
  const [kind,choose]=useState("note");
  const [draft,edit]=useState("");
  const [replyTo,reply]=useState<Post>();
  const [sending,setSending]=useState(false);
  const [questions,filter]=useState(false);
  const [error,setError]=useState("");
  const box=useRef<HTMLTextAreaElement>(null);
  const feed=useRef<HTMLDivElement>(null);
  const answered=new Set(posts.map(p=>p.replyTo));
  const open=posts.filter(p=>p.kind==="question"&&!answered.has(p.id));
  const archived=mission.status==="approved";
  const [expanded,toggle]=useState(linked&&open.length>0);
  async function submit(e:React.FormEvent) {
    e.preventDefault();
    if(!draft.trim()||sending||archived)return;
    setSending(true);setError("");
    try {
      const data=await request({action:"post",id:mission.id,kind:replyTo?"reply":kind,text:draft.trim(),replyTo:replyTo?.id});
      update(data.messages);
      reply(undefined);edit("");filter(false);choose("note");
      feed.current?.scrollTo(0,0);
    } catch(e) {setError((e as Error).message);}
    finally {setSending(false);}
  }
  return <details open={expanded} onToggle={e=>toggle(e.currentTarget.open)} className="mb-4 rounded-lg border px-3 py-1">
    <summary className="text-sm font-medium">
      Mission board <span className="mission-note ml-1">{posts.length}</span>
      {!!open.length&&<span className="ml-2 rounded bg-amber-400/20 px-2 py-1 text-xs">{open.length} unanswered</span>}
    </summary>
    <div className="space-y-3 border-t py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="mission-note">Only this mission · Newest first</span>
        <button type="button" aria-pressed={questions} className="text-xs font-medium text-primary" onClick={()=>filter(!questions)}>
          {questions?"Show all":"Unanswered questions"}
        </button>
      </div>
      <div className="max-h-60 divide-y overflow-y-auto overscroll-contain" ref={feed} aria-live="polite">
        {(questions?open:posts).slice().reverse().map(p=>{
          const parent=p.replyTo&&posts.find(q=>q.id===p.replyTo);
          return <article key={p.id} className="space-y-1 py-2">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <strong>{p.author}</strong>
              <span className="rounded bg-accent px-1.5 py-0.5 capitalize">{p.kind}</span>
              <time className="mission-note">{new Date(p.time).toLocaleTimeString([],{hour:"2-digit",minute:"2-digit"})}</time>
              {p.kind==="question"&&answered.has(p.id)&&<span className="mission-note">Answered</span>}
              {!archived&&p.kind==="question"&&<button className="ml-auto font-medium text-primary" onClick={()=>{reply(p);box.current?.focus();}}>Reply</button>}
            </div>
            {parent&&<p className="mission-note truncate border-l-2 pl-2">{parent.author} · {parent.text}</p>}
            <p className="whitespace-pre-wrap break-words">{p.text}</p>
          </article>;
        })}
        {!(questions?open:posts).length&&<p className="mission-note">{questions?"No unanswered questions.":"Share a decision or ask the team a question."}</p>}
      </div>
      {!archived&&<form onSubmit={submit} className="space-y-2">
        {replyTo&&<div className="flex items-center gap-2 text-xs"><span className="truncate">Replying to {replyTo.author} · {replyTo.text}</span>
          <button type="button" className="ml-auto shrink-0 text-primary" onClick={()=>reply(undefined)}>Cancel reply</button></div>}
        <Textarea ref={box} value={draft} disabled={sending} onChange={e=>edit(e.target.value)} maxLength={600} aria-label="Board message"
          className="min-h-16" placeholder="Share a decision, discovery or question…"/>
        <div className="flex flex-wrap items-center gap-2">
          {!replyTo&&<Select value={kind} onValueChange={choose}>
            <SelectTrigger aria-label="Post type"><SelectValue/></SelectTrigger>
            <SelectContent className="task-options" position="popper">
              {Object.entries(postKinds).map(([k,label])=><SelectItem key={k} value={k}>{label}</SelectItem>)}
            </SelectContent>
          </Select>}
          <span className="mission-note ml-auto">{draft.length}/600</span>
          <Button type="submit" size="sm" disabled={sending||!draft.trim()}>{replyTo?"Send reply":"Post"}</Button>
        </div>
        {error&&<p role="alert">{error}</p>}
        <p className="mission-note">Builders can read updates while working. Later tasks get recent posts. Messages don’t start new work. Keep secrets out.</p>
      </form>}
    </div>
  </details>;
}

const attention = {
  planned:"Mission plan ready", ready:"Mission ready for review",
  failed:"Mission blocked", paused:"Mission paused",
};
function needsAttention(m:Summary) {
  return !!m.questions?.length || Object.hasOwn(attention,m.status);
}

// Keep monitoring when the map is closed. Seed silently so relaunching never replays old alerts.
export function useMissionHistory(open:string,select:(id:string)=>void) {
  const [history,setHistory]=useState<Summary[]>([]);
  const [unavailable,setUnavailable]=useState(false);
  const previous=useRef<Map<string,Summary>|null>(null);
  useEffect(()=>{
    let disposed=false;
    let timer:ReturnType<typeof setTimeout>;
    async function refresh() {
      let delay=15000;
      try {
        const {missions}: {missions:Summary[]}=await request();
        if(disposed)return;
        const prev=previous.current;
        for(const item of missions) {
          const before=prev?.get(item.id);
          const question=item.questions?.some(id=>!before?.questions?.includes(id));
          const changed=before?.status!==item.status && Object.hasOwn(attention,item.status);
          if(!open && prev && (question||changed)) {
            toast(question?"A builder has a question":attention[item.status as keyof typeof attention],{
              id:"mission-"+item.id,description:item.goal.slice(0,100),duration:9000,
              action:{label:"View",onClick:()=>{
                if(!document.querySelector('[role="dialog"]'))select(item.id);
              }},
            });
          }
        }
        previous.current=new Map(missions.map(m=>[m.id,m]));
        setHistory(missions);
        setUnavailable(false);
        if(open||missions.some(activeMission))delay=3500;
      } catch {if(!disposed)setUnavailable(true);}
      if(!disposed)timer=setTimeout(refresh,delay);
    }
    void refresh();
    return ()=>{disposed=true;clearTimeout(timer);};
  },[open,select]);
  const waiting=history.filter(needsAttention);
  const running=history.filter(m=>activeMission(m)&&!needsAttention(m));
  const past=history.filter(m=>!activeMission(m)&&!needsAttention(m));
  return {history:[...waiting,...running,...past],waiting:waiting.length,running:running.length,unavailable};
}

const stations=["Planner","Builder 1","Builder 2","QA","Reviewer"];
const positions=[11,29.75,48.75,73.5,90];
const sprites=["d","a","g","c","e"];
function Village({mission:m,inspect}:{mission?:Mission;inspect?:(role:string)=>void}) {
  const builders=m?.jobs.map((j,i)=>j.state==="working"?i+1:0).filter(Boolean)??[];
  return <div className="village-window">
    <div className="village" aria-label="Mission village">
      {stations.map((label,i)=>{
        const job=builders.length===1&&builders[0]===2 ? (i===2?2:0) : builders[i-1];
        const role=i===1||i===2 ? "Builder "+(job||i) : label;
        const moving=m && activeMission(m) && [m.status==="planning",!!job,!!job,m.status==="verifying",m.status==="reviewing"][i];
        const complete=m && [!!m.jobs.length,m.jobs[0]?.state==="done",m.jobs[1]?.state==="done",m.checks?.some(c=>c.status==="passed")&&!m.checks.some(c=>c.status!=="passed"),m.verdict==="Checks passed"||m.verdict==="Review only"][i];
        return <button key={role+i+String(moving)} type="button" aria-label={role} disabled={!inspect}
          onClick={()=>inspect?.(role)} className="traveler" data-moving={!!moving}
          style={{left:positions[i]+"%","--journey":((positions[i-1]??0)-positions[i])*100/8+"%"} as React.CSSProperties}>
          <Companion id={sprites[i]} active={!!moving}/>
          <span className="station">{complete&&!moving&&<Check size={12}/>}{role}</span>
        </button>;
      })}
    </div>
  </div>;
}

function Choice({label,value,items,change}:{label:string;value:string;items:Record<string,string>;change:(v:string)=>void}) {
  return <div className="grid gap-1.5">
    <span className="text-xs font-medium">{label}</span>
    <Select value={value} onValueChange={change}>
      <SelectTrigger aria-label={label} className="w-full"><SelectValue/></SelectTrigger>
      <SelectContent className="task-options" position="popper">
        {Object.entries(items).map(([key,name])=><SelectItem key={key} value={key}>{name}</SelectItem>)}
      </SelectContent>
    </Select>
  </div>;
}

function Launch({installed,folder,home,busy,send}:{installed:AgentId[];folder?:string;home:string;busy:boolean;send:(body:object)=>void}) {
  const available=teamAgents.filter(a=>installed.includes(a));
  const agents=Object.fromEntries(available.map(a=>[a,agentInfo(a).label]));
  const [builder,setBuilder]=useState<string>(available[0]||"");
  const [reviewer,setReviewer]=useState<string>(available[1]||available[0]||"");
  const [mode,setMode]=useState("auto");
  const [goal,setGoal]=useState("");
  const [cwd,setFolder]=useState(shortPath(folder,home));
  const [memoryBusy,setMemoryBusy]=useState(true);
  const [install,setInstall]=useState(false);
  const plan=resolveMode(mode,goal) as ReviewMode;
  async function browse() {
    try {
      const bridge=desktop();
      const start=cwd||"~";
      const picked=bridge?await bridge.pickFolder(start.replace(/^~(?=$|\/)/,home)):(await act({action:"pick-folder",start})).path;
      if(picked) setFolder(shortPath(picked,home));
    } catch(e) {toast.error((e as Error).message);}
  }
  return <form className="space-y-4" onSubmit={e=>{e.preventDefault();if(memoryBusy)return;send({action:"start",memoryVersion:new FormData(e.currentTarget).get("memoryVersion"),goal,cwd,builder,reviewer,mode,install:install&&plan!=="code"});}}>
    <div className="space-y-1.5">
      <label htmlFor="objective" className="font-medium">Mission objective</label>
      <Textarea id="objective" placeholder="What should your team build?" required maxLength={8000} value={goal} onChange={e=>setGoal(e.target.value)}/>
    </div>
    <div className="space-y-1.5">
      <label htmlFor="repository" className="font-medium">Git repository</label>
      <div className="flex gap-2">
        <Input id="repository" value={cwd} placeholder="~/Documents/project" onChange={e=>setFolder(e.target.value)} required/>
        <Button type="button" variant="outline" onClick={browse}><FolderOpen/> Browse</Button>
      </div>
      <p className="mission-note">Starts from the latest local commit. Uncommitted edits stay in your checkout.</p>
    </div>
    <ProjectMemory key={cwd} cwd={cwd} launch setBusy={setMemoryBusy}/>
    {available.length?<div className="grid gap-3 sm:grid-cols-3">
      <Choice label="Builders" value={builder} items={agents} change={setBuilder}/>
      <Choice label="Planner & reviewer" value={reviewer} items={agents} change={setReviewer}/>
      <Choice label="Verification" value={mode} items={{...reviewModes,auto:"Auto · "+reviewModes[plan]}} change={setMode}/>
    </div>:<p>Install Codex or Claude Code to start a mission.</p>}
    {plan!=="code"&&<label className="flex items-center gap-2 text-xs">
      <input type="checkbox" checked={install} onChange={e=>setInstall(e.target.checked)}/>
      Install npm dependencies from the lockfile before QA (lifecycle scripts disabled)
    </label>}
    <p className="mission-note flex gap-2"><ShieldCheck size={16} className="shrink-0"/>Choose a trusted repo. Agents use your CLI accounts and checks run locally. Approve the plan before builders start making local commits.</p>
    <div className="flex items-center justify-end gap-3 border-t pt-4">
      <Button type="submit" disabled={busy||memoryBusy||!goal.trim()||!cwd.trim()||!builder||!reviewer}>Create plan <ChevronRight/></Button>
    </div>
  </form>;
}

function Board({m,busy,send,role,inspect}:{m:Mission;busy:boolean;send:(body:object)=>void;role:string;inspect:(v:string)=>void}) {
  const [guidance,setGuidance]=useState("");
  const [memoryBusy,setMemoryBusy]=useState(false);
  const [patch,setPatch]=useState("");
  async function showPatch() {
    try {
      const res=await fetch("/api/missions?id="+m.id+"&diff=1",{headers:{"x-agent-deck":"1"}});
      const data=await res.json();
      if (!res.ok) throw Error(data.error);
      setPatch(data.patch||"No changes.");
    } catch(e) {toast.error((e as Error).message);}
  }
  const active=activeMission(m);
  const command=(action:string)=>send({id:m.id,action,guidance});
  const total=m.events.reduce((n,e)=>n+(e.tokens||0),0);
  const costs=m.events.filter(e=>typeof e.cost==="number");
  const events=m.events.filter(e=>!role||role===e.role);
  const canResume=!active&&m.status!=="approved";
  const completed=m.jobs.filter(j=>j.state==="done").length;
  return <div className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <strong className="text-base">{m.stopping?"Stopping…":m.pausing?"Pausing after this stage":missionLabels[m.status]}</strong>
      <span className="mission-note">{agentInfo(m.builder).label} builders · {agentInfo(m.reviewer).label} planner & reviewer</span>
    </div>
    <p className="whitespace-pre-wrap break-words">{m.goal}</p>
    {m.error&&<p role="alert" className="rounded bg-red-400/10 p-3 break-words">{m.error}</p>}
    {!!m.jobs.length&&<section>
      <h3 className="flex justify-between"><span>Task route</span><span className="mission-note">{completed} / {m.jobs.length} complete</span></h3>
      {m.jobs.map((job,i)=><div key={i} className="mission-job">
        <button type="button" className="flex w-full items-start gap-3 text-left" onClick={()=>inspect("Builder "+(i+1))}>
          <span className="mission-number">{job.state==="done"?<Check size={14}/>:i+1}</span>
          <span className="min-w-0 flex-1 break-words">{job.title}
            <small className="mission-note block">{job.depends.length?"After "+job.depends.map(d=>"#"+d).join(", "):"Independent"} {job.commit&&" · "+job.commit.slice(0,8)}</small>
          </span>
          <span className="mission-note capitalize">{job.state}</span>
        </button>
        {job.error&&<p className="mt-2 text-xs break-all">{job.error} {job.path}</p>}
        {job.report&&<details><summary>Builder report</summary><pre>{job.report}</pre></details>}
      </div>)}
    </section>}
    {m.checks&&<section>
      <h3>{reviewModes[m.resolvedMode||"code"]} · {m.verdict||"Verification"}</h3>
      <Results id={m.id} checks={m.checks} api="/api/missions"/>
    </section>}
    {m.memory&&<details><summary>Project notes used for this mission</summary><pre>{m.memory}</pre></details>}
    {m.review&&<section><h3>Independent review</h3><pre>{m.review}</pre></section>}
    {(m.status==="ready"||m.status==="approved")&&<section>
      <ProjectMemory key={m.id} cwd={m.cwd} lesson={m.lesson} setBusy={setMemoryBusy}/>
      <Button className="mt-3" variant="outline" size="sm" onClick={()=>patch?setPatch(""):showPatch()}>{patch?"Hide diff":"View combined diff"}</Button>
      {patch&&<pre>{patch}</pre>}
    </section>}
    <details>
      <summary>Local branch · {m.branch}</summary>
      <pre>{m.cwd}{"\n"}Base {m.base.slice(0,10)}{"\n"}{m.workspace}{"\n"}{m.diff||"No combined changes yet."}</pre>
    </details>
    <div className="mission-note">
      {total?total.toLocaleString()+" reported tokens":"Token usage unavailable"} · {costs.length?"$"+costs.reduce((n,e)=>n+(e.cost||0),0).toFixed(3)+" reported across "+costs.length+" calls":"Cost unavailable"}
    </div>
    <details id="mission-inspect" key={role} open={!!role}>
      <summary>{role||"All agents"} · Activity log</summary>
      {role&&<Button variant="ghost" size="sm" onClick={()=>inspect("")}>Show all</Button>}
      {!events.length&&<p className="mission-note">No activity yet.</p>}
      {events.slice().reverse().map((event,i)=><details key={i}>
        <summary>{event.role} · {new Date(event.time).toLocaleTimeString()} · {event.text.slice(0,55)}</summary>
        <pre>{event.text}</pre>
      </details>)}
    </details>
    {canResume&&<Textarea aria-label="Mission guidance" placeholder={m.status==="ready"?"Describe changes to request…":"Optional guidance for the next stage…"}
      maxLength={4000} value={guidance} onChange={e=>setGuidance(e.target.value)}/>}
    {m.status==="ready"&&<p className="mission-note">Approval records your decision locally. The branch stays separate. Nothing is merged into your checkout or pushed.</p>}
    <div className="flex flex-wrap justify-end gap-2">
      {active&&<>
        <Button disabled={busy||m.stopping} variant="outline" onClick={()=>command("stop")}>Stop</Button>
        {["running","verifying"].includes(m.status)&&<Button disabled={busy||m.pausing||m.stopping} onClick={()=>command("pause")}>Pause after stage</Button>}
      </>}
      {canResume&&<Button disabled={busy||memoryBusy||(m.status==="ready"&&!guidance.trim())} onClick={()=>command("resume")}>
        {m.status==="planned"?"Approve plan & start":m.status==="ready"?"Request changes":m.status==="failed"?"Retry":"Resume"}
      </Button>}
      {m.status==="ready"&&<Button disabled={busy||memoryBusy} className="mission-gold" onClick={()=>{
        if(m.verdict==="Checks passed"||window.confirm("Record approval with verdict “"+m.verdict+"”?")) command("approve");
      }}>Mark approved</Button>}
    </div>
  </div>;
}

export function Missions({close,installed,home,folder,initial,monitor}:{initial:string;monitor:ReturnType<typeof useMissionHistory>;close:()=>void;installed:AgentId[];home:string;folder?:string}) {
  const [view,setView]=useState(initial);
  const {history,waiting,running,unavailable}=monitor;
  const [mission,setMission]=useState<Mission>();
  const [board,setBoard]=useState<{id:string;posts:Post[]}>({id:"",posts:[]});
  const currentView=useRef(view);
  useEffect(()=>{currentView.current=view;},[view]);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [role,setRole]=useState("");
  useEffect(()=>{
    document.querySelector(".mission-panel")?.scrollTo(0,0);
  },[view]);
  const selected=view!=="list"&&view!=="new";
  const m=selected&&mission?.id===view?mission:undefined;
  useEffect(()=>{
    if(!selected||busy) return;
    let disposed=false;
    let timer:ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const data=await request(undefined,view);
        if(disposed)return;
        setMission(data.mission);
        setBoard({id:view,posts:data.messages??[]});
      } catch(e) {if(!disposed)setError((e as Error).message);}
      if(!disposed)timer=setTimeout(refresh,1300);
    }
    void refresh();
    return ()=>{disposed=true;clearTimeout(timer);};
  },[view,busy,selected]);
  async function send(body:object) {
    setBusy(true);setError("");
    try {
      const {mission}=await request(body);
      setMission(mission);setView(mission.id);setRole("");
      document.querySelector(".mission-panel")?.scrollTo(0,0);
    } catch(e) {setError((e as Error).message);}
    finally {setBusy(false);}
  }
  function open(v:string) {setRole("");setError("");setView(v);}
  function inspect(r:string) {
    setRole(r);
    requestAnimationFrame(()=>document.getElementById("mission-inspect")?.scrollIntoView({block:"nearest"}));
  }
  return <Dialog open onOpenChange={v=>{if(!v)close();}}>
    <DialogContent className="mission-panel task-launcher max-h-[94dvh] gap-0 overflow-y-auto p-0 sm:max-w-[820px]">
      <div className="flex items-center justify-between gap-2 py-3 pr-12 pl-4">
        <DialogTitle className="flex items-center gap-2">
          {view==="list"?<MapIcon size={22}/>:<button aria-label="Mission list" onClick={()=>open("list")}><ArrowLeft size={20}/></button>}
          {view==="new"?"New mission":selected?"Mission map":"Missions"}
        </DialogTitle>
        <DialogDescription className="sr-only">Plan, run and inspect isolated coding missions.</DialogDescription>
        {view==="list"&&<Button className="mission-gold" size="sm" onClick={()=>open("new")}><Plus/>New mission</Button>}
        {m&&<span className="mission-note">{missionLabels[m.status]}</span>}
      </div>
      <Village mission={m} inspect={m?inspect:undefined}/>
      <div className="min-w-0 p-5" key={view}>
        {error&&<p className="mb-3" role="alert">{error}</p>}
        {view==="new"?<Launch {...{installed,folder,home,busy,send}}/>:view==="list"?<>
          {unavailable&&<p role="alert">Mission history unavailable. Check your local server.</p>}
          {!!history.length&&<p className="mission-note">{waiting} need attention · {running} running</p>}
          {history.length===0&&!error&&!unavailable&&<div className="space-y-3 py-3 text-center">
            <h3>Give your party a goal</h3>
            <p className="mission-note">Approve a plan, follow your builders and review one combined branch.</p>
            <Button className="mission-gold" onClick={()=>open("new")}>Plan your first mission</Button>
          </div>}
          {history.map(item=><button key={item.id} className="flex w-full items-center gap-3 border-b py-3 text-left hover:text-primary" onClick={()=>open(item.id)}>
            <Companion id={item.id}/><span className="min-w-0 flex-1 truncate">{item.goal}<small className="mission-note block">{item.branch}</small></span>
            <span className={needsAttention(item)?"text-xs font-semibold text-primary":"text-xs"}>{item.questions?.length?"Question pending":missionLabels[item.status]}</span><ChevronRight size={15}/>
          </button>)}
        </>:m?<>
          <MissionBoard mission={m} linked={view===initial} posts={board.id===m.id?board.posts:[]}
            update={posts=>{if(currentView.current===m.id)setBoard({id:m.id,posts});}}/>
          <Board key={m.status} {...{m,busy,send,role,inspect}}/>
        </>:"Loading…"}
      </div>
    </DialogContent>
  </Dialog>;
}
