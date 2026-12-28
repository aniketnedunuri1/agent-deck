"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { GitBranch, MonitorCheck, ClipboardCheck, TriangleAlert, ArrowLeft, Check, ChevronRight, FolderOpen, Map as MapIcon, Plus, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";
import { Select,SelectContent,SelectItem,SelectTrigger,SelectValue } from "./ui/select";
import { brief, outcome, problem, checkPlan, missionProgress, duration, reviewFindings } from "@/lib/mission-summary";
import { activeMission,followUpLimit,missionLabels,type Mission } from "@/lib/missions";
import { reviewModes,teamAgents, type ReviewMode } from "@/lib/teams";
import type { AgentId } from "@/lib/types";
import { act, desktop, shortPath } from "@/lib/client";
import { chooseBuilders,reserve } from "../../scripts/mission-capacity.mjs";
import { resolveMissionMode } from "../../scripts/qa-plan.mjs";
import { Companion } from "./party";
import { AgentSettings, CrewSettings, defaults, useCrewDefaults } from "./mission-agents";
import { defaultCrew, assignmentLabel, validAssignment, type Crew } from "@/lib/mission-agents";
import { ProjectMemory } from "./project-memory";
import { Results } from "./verification-report";
import { MissionDelivery } from "./mission-delivery";
import { Village } from "./mission-village";
import { MissionTrace } from "./mission-trace";
import { taskStates } from "./village-state";
import "./missions.css";

type Summary=Pick<Mission,"id"|"status"|"goal"|"branch">&{questions?:string[];verdict?:string;total?:number;completed?:number};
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
  const [expanded,toggle]=useState(linked);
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
  return <details id="mission-board" open={expanded} onToggle={e=>toggle(e.currentTarget.open)} className="mb-4 rounded-lg border px-3 py-1">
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
      <div className={posts.length>1?"max-h-[50dvh] divide-y overflow-y-auto":"divide-y"} ref={feed} aria-live="polite">
        {(questions?open:posts).slice().reverse().map(p=>{
          const parent=p.replyTo&&posts.find(q=>q.id===p.replyTo);
          return <article id={"mission-post-"+p.id} tabIndex={-1} key={p.id} className="space-y-1 py-2">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <strong>{p.author}</strong>
              <span className="rounded bg-accent px-1.5 py-0.5 capitalize">{p.kind}</span>
              <time className="mission-note">{new Date(p.time).toLocaleTimeString([],{hour:"2-digit",minute:"2-digit"})}</time>
              {p.kind==="question"&&answered.has(p.id)&&<span className="mission-note">Answered</span>}
              {!archived&&p.kind==="question"&&<button className="ml-auto font-medium text-primary" onClick={()=>{reply(p);box.current?.focus();}}>Reply</button>}
            </div>
            {parent&&<p className="mission-note truncate border-l-2 pl-2">{parent.author} · {parent.text}</p>}
            {p.author==="Planner"&&p.kind==="update"?
              <details className="rounded bg-accent/40 px-3">
                <summary className="text-xs font-medium text-primary">View full plan · {mission.jobs.length} tasks</summary>
                <p className="pb-3 whitespace-pre-wrap break-words">{p.text}</p>
              </details>:<p className="whitespace-pre-wrap break-words">{p.text}</p>}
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
export function useMissionHistory(open:string,select:(id:string)=>void, enabled=true) {
  const [history,setHistory]=useState<Summary[]>([]);
  const [unavailable,setUnavailable]=useState(false);
  const previous=useRef<Map<string,Summary>|null>(null);
  useEffect(()=>{
    if (!enabled) return;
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
  },[open,select,enabled]);
  const waiting=history.filter(needsAttention);
  const running=history.filter(m=>activeMission(m)&&!needsAttention(m));
  const past=history.filter(m=>!activeMission(m)&&!needsAttention(m));
  return {history:[...waiting,...running,...past],waiting:waiting.length,running:running.length,unavailable};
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

function Launch({installed,folder,home,busy,send,objective}:{objective?:string;installed:AgentId[];folder?:string;home:string;busy:boolean;send:(body:object)=>void}) {
  const available=teamAgents.filter(a=>installed.includes(a));
  const saved=useCrewDefaults();
  const [custom,setCustom]=useState<Crew>();
  const selected=custom??saved??defaultCrew(available[0]??"codex");
  const crew={...selected,reviewer:selected.planner};
  const builder=crew.builder.agent, reviewer=crew.reviewer.agent;
  const canLaunch=saved!==undefined&&Object.values(crew).every(a=>validAssignment(a)&&installed.includes(a.agent));
  const [mode,setMode]=useState("auto");
  const [goal,setGoal]=useState(objective ?? "");
  const [cwd,setFolder]=useState(shortPath(folder,home));
  const [memoryBusy,setMemoryBusy]=useState(true);
  const [install,setInstall]=useState(true);
  const plan=resolveMissionMode(mode,goal) as Exclude<ReviewMode,"auto"|"browser">;
  async function browse() {
    try {
      const bridge=desktop();
      const start=cwd||"~";
      const picked=bridge?await bridge.pickFolder(start.replace(/^~(?=$|\/)/,home)):(await act({action:"pick-folder",start})).path;
      if(picked) setFolder(shortPath(picked,home));
    } catch(e) {toast.error((e as Error).message);}
  }
  return <form className="space-y-4" onSubmit={e=>{e.preventDefault();if(memoryBusy||!canLaunch)return;send({action:"start",crew,memoryVersion:new FormData(e.currentTarget).get("memoryVersion"),goal,cwd,builder,reviewer,mode,install:install&&plan!=="code",installBuilders:install});}}>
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
    {available.length?<div className="grid items-start gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
      {saved===undefined?<p>Loading agents…</p>:<CrewSettings installed={installed} crew={crew} change={setCustom}/>}
      <Choice label="Verification" value={mode} items={{auto:"Auto · "+reviewModes[plan],code:reviewModes.code,testing:reviewModes.testing,full:"Project checks"}} change={setMode}/>
    </div>:<p>Install Codex or Claude Code to start a mission.</p>}
    {plan!=="code"&&<label className="flex items-center gap-2 text-xs">
      <input type="checkbox" checked={install} onChange={e=>setInstall(e.target.checked)}/>
      Run npm ci on the baseline, each builder and combined workspace with an npm lockfile (install scripts disabled)
    </label>}
    <p className="mission-note">Browser QA is off. New worktrees exclude ignored node_modules. {plan==="code"?"No automated installs or tests.":"After approval, selected checks run on the original commit before builders start and again after integration."}</p>
    <p className="mission-note flex gap-2"><ShieldCheck size={16} className="shrink-0"/>Choose a trusted repo. Agents use your CLI accounts and checks run locally. Approve the plan before builders start making local commits.</p>
    <div className="flex items-center justify-end gap-3 border-t pt-4">
      <Button type="submit" disabled={busy||memoryBusy||!goal.trim()||!cwd.trim()||!canLaunch}>Create plan <ChevronRight/></Button>
    </div>
  </form>;
}

const pages=["Overview","Checks","Review","Board","Activity","GitHub"] as const;
type Page=typeof pages[number];

function Board({classic,setClassic,m,busy,send,role,inspect,installed,posts,update,error,page,setPage}:{
  classic:boolean;setClassic:(value:boolean)=>void;
  page:Page;setPage:(page:Page)=>void;posts:Post[];update:(posts:Post[])=>void;error:string;
  installed:AgentId[];m:Mission;busy:boolean;send:(body:object)=>Promise<void>;role:string;inspect:(v:string)=>void}) {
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
  const planned=m.status==="planned";
  const crew=m.crew??{...defaultCrew(m.reviewer),builder:{agent:m.builder,model:""}};
  const [dynamic,setDynamic]=useState(true);
  const [assignments,setAssignments]=useState(()=>m.jobs.map(j=>j.assignment??crew.builder));
  const [reviewAssignment,setReview]=useState(crew.reviewer);
  const previewJobs=planned?m.jobs.map((j,i)=>({...j,assignment:assignments[i]})):m.jobs;
  const starts=planned&&m.capacity?chooseBuilders(previewJobs,m.capacity,crew.builder).length:0;
  const providers=[...new Set(previewJobs.map(j=>(j.assignment??crew.builder).agent))];
  const validRoles=!planned||[...assignments,reviewAssignment].every(a=>validAssignment(a)&&installed.includes(a.agent));
  const [revision,setRevision]=useState(()=>m.review&&outcome(m).suggestion?"repair":"scope");
  const command=(action:string)=>send({id:m.id,action,guidance,revision,...(planned?{assignments,reviewAssignment,dynamic}:{})});
  const events=m.events.filter(e=>!role||role===e.role);
  const total=events.reduce((n,e)=>n+(e.tokens||0),0);
  const costs=events.filter(e=>typeof e.cost==="number");
  const canResume=!active&&m.status!=="approved";
  const {
    items,resolved,setup,checks,failed,skipped,findings,changes,unverified,unresolved,issue,browserFlow,suggestion
  }=useMemo(()=>outcome(m),[m]);
  const [flow,setFlow]=useState(m.recheck?.job??Math.max(0,browserFlow));
  const [decision,decide]=useState<"approve"|"fix"|"reopen"|"">("");
  const [retesting,retest]=useState(false);
  const approved=m.status==="approved",ready=m.status==="ready",finished=approved||ready;
  const content=useRef<HTMLDivElement>(null);

  const canCheck=finished&&checks.some(c=>["Browser","Desktop","Mobile"].includes(c.name))&&!!m.jobs[flow]?.report;
  const go=(next:Page)=>{setPage(next);content.current?.scrollTo(0,0);};
  const {stage,start,working,previous,counts,reviews}=missionProgress(m);
  const states=taskStates(m);
  const village=useMemo(()=>({...m,checks}),[m,checks]);
  function showQuestion(id:string) {
    go("Board");
    requestAnimationFrame(()=>{
      const board=document.querySelector<HTMLDetailsElement>("#mission-board");
      if(board)board.open=true;
      document.getElementById("mission-post-"+id)?.focus();
    });
  }
  const mode=m.resolvedMode??"code";
  const checkLabel=mode==="full"?"Project checks":reviewModes[mode];
  const [now,tick]=useState(()=>Date.now());
  useEffect(()=>{
    if(!active)return;
    const timer=setInterval(()=>tick(Date.now()),1000);
    return ()=>clearInterval(timer);
  },[active]);
  const stale=active&&!!m.heartbeat&&now-m.heartbeat>20000;
  const previousFindings=previous?reviewFindings(previous.text):[];
  const reviewText=m.status==="reviewing"?"In progress":changes?"Changes requested":unverified?"Review incomplete":m.review?"Reviewer passed":"Queued";
  const checkText=setup&&failed.length===1?"Setup blocked":failed.length?failed.length+" failed":skipped.length?skipped.length+" skipped":
    mode==="code"?"Off":m.status==="verifying"?"Running checks":checks.length?checks.length+" passed":"Queued";
  const browserPassed=mode==="browser"&&!issue&&["Desktop","Mobile"].every(name=>checks.some(c=>c.name===name&&c.status==="passed"));
  const nextStep=approved?(unresolved?"Reopen review to request fixes.":"Open GitHub to check delivery or publish the approved commit."):
    ready&&setup?"Restore dependencies and retry checks on this commit. The reviewer’s decision stays in place.":
    ready?(unresolved?"Resolve the findings or review them before approving.":"Review the diff, then decide whether to approve locally."):
    planned?"Review the plan and start the builders. The planner’s model handles final review unless you change the reviewer.":
    m.status==="failed"?"Inspect the blocked step. Retry keeps completed work.":
    m.status==="paused"||m.status==="stopped"?"Resume when you’re ready. Completed work is saved.":
    m.status==="planning"?"The planner is preparing your task list. You’ll approve it before work starts.":
    m.status==="verifying"?(checks.length?"Latest result · "+checks.at(-1)?.name+" "+checks.at(-1)?.status:"Checking the combined branch.") :
    m.status==="reviewing"?"All tasks built. The reviewer is checking the diff against your goal and the results.":
    m.replanning?"Checking for missing work…":working.length?working.map(i=>"Builder "+(i+1)+" · "+assignmentLabel(assignments[i]??crew.builder)).join(" / "):m.capacity?.batch===0?(m.capacity.pressure==="high"?"Waiting for memory pressure to drop.":"Waiting for CPU usage to drop."):"Combining finished work.";
  const current=m.stopping?"Stopping…":m.pausing?"Pausing after this stage":approved?"Approved locally":
    ready&&setup?"Project checks blocked":
    ready?(unresolved?"Run complete · Needs attention":"Run complete · Awaiting approval"):
    m.status==="running"&&m.replanning?"Replanning":m.status==="running"&&previous?"Building revision":missionLabels[m.status];
  const openQuestions=posts.filter(p=>p.kind==="question"&&!posts.some(r=>r.replyTo===p.id)).length;
  const disabled=busy||memoryBusy;
  const [retrying,setRetrying]=useState(false);
  async function retryChecks(install:boolean) {
    setRetrying(true);
    try {
      if(guidance===suggestion)setGuidance("");
      await send({id:m.id,action:"retryChecks",head:m.head,install});
    }
    finally {setRetrying(false);}
  }
  const recovery=ready&&["testing","full"].includes(mode)&&<div className="space-y-2 rounded-lg border p-3">
    <p className="mission-note">Rerun project checks on {m.head?.slice(0,8)}. No builders or reviewer run. {m.npmLock&&"Install replaces local node_modules using npm ci with lifecycle scripts disabled."}</p>
    <div className="flex flex-wrap gap-2">
      {m.npmLock&&<Button disabled={disabled} variant={setup?"default":"outline"} onClick={()=>retryChecks(true)}>Install dependencies & retry checks</Button>}
      <Button disabled={disabled} variant="outline" onClick={()=>retryChecks(false)}>Retry checks</Button>
      {retrying&&<span role="status">Running project checks…</span>}
    </div>
  </div>;
  const browser=checks.filter(c=>["Browser","Desktop","Mobile","Interaction"].includes(c.name));
  const coverage=browser.length?browser.map(c=>c.name+" "+c.status).join(" · "):"Browser QA off";
  const newlyFound=items.filter(f=>f.status==="new").length;
  const stillOpen=items.filter(f=>f.status==="open").length;
  const delta=[resolved&&resolved+" resolved",newlyFound&&newlyFound+" newly found",stillOpen&&stillOpen+" still open"].filter(Boolean).join(" · ");
  return <div className="mission-desk">
    <nav className="mission-tabs" aria-label="Mission views">
      {pages.filter(name=>name!=="GitHub"||approved).map(name=><button type="button" key={name} aria-pressed={page===name} onClick={()=>go(name)}>
        {name}
        {((name==="Checks"&&issue)||(name==="Board"&&openQuestions>0)||(name==="Review"&&(changes||unverified)))&&<i aria-label="Needs attention"/>}
      </button>)}
    </nav>
    <ol className="mission-track" aria-label="Mission progress">
      {["Plan","Build","Checks","Review","Approve"].map((label,i)=>{
        const done=i<stage||approved;
        const state=i===2&&mode==="code"?"skip":(i===2&&issue)||(i===3&&(changes||unverified))||(i===stage&&m.status==="failed")?"warn":
          done?"done":stage===i?"current":"later";
        return <li key={label} data-step={state} aria-current={i===stage&&!approved?"step":undefined}>
          <span>{state==="done"?<Check size={12}/>:state==="warn"?"!":state==="skip"?"–":i+1}</span>
          {i===4&&approved?"Approved":label}
          <span className="sr-only">{state==="skip"?"skipped":state==="warn"?"needs attention":state}</span>
        </li>;
      })}
    </ol>
    <div className="mission-scroll" ref={content}>
      {error&&<p className="mb-3 rounded border p-2 text-sm" role="alert">{error}</p>}
      <section hidden={page!=="Overview"}>
        <div className="mission-overview">
          <div className="min-w-0">
            <Village active={page==="Overview"} classic={classic} setClassic={setClassic} mission={village} {...{posts,inspect,showQuestion}}/>
            <div className="flex items-center justify-between gap-3 py-2">
              <strong className="text-xs">{counts||"Planning"}</strong>
              <div className="flex flex-1 gap-1">{m.jobs.map((j,i)=><span key={i} className="mission-meter" data-state={j.state}/>)}</div>
              <button className="text-xs text-primary" onClick={()=>go("Activity")}>Activity →</button>
            </div>
          </div>
          <div className="min-w-0 space-y-2 mission-now">
            <div className="flex flex-wrap items-center gap-2">
              <span className="desk-status" role="status" data-warn={!!(issue||changes||m.error||unverified)}>{current}</span>
              {active&&<span className="mission-clock" data-stale={stale} title="Time in this stage">{stale?"Waiting for worker":m.heartbeat?"Live":"In progress"} · {duration(now-start)}</span>}
              {approved&&unresolved&&<span className="text-xs text-muted-foreground">Issues remain</span>}
            </div>
            <p className="text-sm leading-5">{nextStep}</p>
            {m.capacity&&(planned||m.status==="running"||m.status==="paused")&&
              <div className="rounded-lg border px-3 py-2 text-xs space-y-1">
                <strong>{planned?`First launch estimate · ${starts} of ${m.jobs.length} builders`:`${working.length} running · ${m.jobs.filter(j=>j.state==="waiting").length} waiting`}</strong>
                {providers.map(agent=>{
                  const quota=m.capacity?.providers[agent];
                  return <p key={agent}>{agent==="codex"?"Codex":"Claude"} · {quota?
                    `${Math.floor(quota.left)}% remaining${quota.reset?" · resets "+new Date(quota.reset*1000).toLocaleString():""}`:
                    "Quota unavailable · slower launches"}</p>;
                })}
                {m.capacity.pressure&&<p>CPU {m.capacity.cpu==null?"unavailable":m.capacity.cpu+"%"} · Memory pressure {m.capacity.pressure}</p>}
                <p className="mission-note">Builders start gradually as resources allow. Missions reserves {reserve}% of known quota for review and fixes.</p>
                {m.capacity.batch===0&&m.status!=="paused"&&<p>High system load. New builders will start automatically when load drops.</p>}
                {planned&&!starts&&m.capacity.batch!==0&&<p>Builders will wait if quota is still low at approval.</p>}
              </div>}
            {active&&<div className="mission-note">
              {m.status==="running"&&working.map(i=>{
                const files=m.edits?.[i];
                return files?.length?<details key={i}><summary className="text-primary">{working.length>1?"Builder "+(i+1)+" · ":""}{files.length} {files.length===1?"file":"files"} changed so far</summary>
                  {files.map(file=><div className="font-mono" key={file}>{file}</div>)}</details>:null;
              })}
              {m.heartbeat&&<span>Worker signal {duration(now-m.heartbeat)} ago · </span>}
              {m.status==="running"?(mode==="code"?"Next · Read-only review":"Next · "+checkLabel):m.status==="reviewing"?"Next · Your decision":m.status==="planning"?"Next · Approve plan":"Next · Read-only review"}
            </div>}
            <button className="desk-summary" onClick={()=>go("Checks")}><MonitorCheck size={16}/><span>{mode==="code"?"Automated checks":checkLabel}</span>
              <b data-warn={!!issue}>{browserPassed?"Desktop + mobile passed":checkText}</b><ChevronRight size={15}/></button>
            <button className="desk-summary" onClick={()=>go("Review")}><ClipboardCheck size={16}/><span>Code review<small className="mission-note block">{assignmentLabel(reviewAssignment)} · Read-only</small></span>
              <b data-warn={changes||unverified}>{findings.length&&changes?findings.length+(findings.length===1?" finding":" findings"):reviewText}</b><ChevronRight size={15}/></button>
            {m.preflightResult&&<p className="mission-note">{m.preflightResult}</p>}
            {planned&&mode!=="code"&&<p className="mission-note">{m.npmLock?(m.install?"Locked npm install enabled for baseline, builders and combined checks.":"Install off. Worktrees start without ignored dependencies."):"No npm lockfile detected. Automatic install unavailable."}</p>}
            <p className="mission-note">{delta&&delta+" · "}{coverage}{finished&&" · Worker idle"}</p>
            {!!openQuestions&&<button className="text-xs font-semibold text-primary" onClick={()=>go("Board")}>{openQuestions} unanswered on the board →</button>}
          </div>
        </div>
        {!m.review&&previous&&<button className="desk-branch" onClick={()=>go("Review")}>
          <ClipboardCheck size={16}/><strong>Previous review</strong>
          <span>{previousFindings.length?previousFindings.length+" findings · ": ""}{previous.text.split("\n")[0].replace(/^VERDICT:\s*/i,"").toLowerCase()}</span>
          <ChevronRight size={16}/>
        </button>}
        {issue&&<button className="desk-warning" onClick={()=>go("Checks")}><TriangleAlert size={17}/><span><strong>{issue.name} · {issue.status}</strong> {problem(issue)}</span><ChevronRight size={16}/></button>}
        {(setup||retrying)&&recovery}
        {m.error&&<details className="desk-warning"><summary>{brief(m.error)} · Details</summary><pre>{m.error}</pre></details>}
        {finished&&<button className="desk-branch" onClick={()=>go("Review")}>
          <GitBranch size={16}/><strong>{m.branch}</strong><code>{m.head?.slice(0,8)}</code>
          <span>{approved?"Local approval saved. Check GitHub for delivery status.":"Separate local branch. Your checkout is unchanged."}</span>
          <ChevronRight size={16}/>
        </button>}
        <div className="mt-3 space-y-2">
          {planned&&<AgentSettings installed={installed}
            rows={[...assignments.map((value,i)=>({name:"Builder "+(i+1),value})),{name:"Reviewer",value:reviewAssignment}]}
            change={(index,a)=>index===assignments.length?setReview(a):setAssignments(list=>list.map((prev,i)=>i===index?a:prev))}
            label="Use defaults" action={async()=>{
              try {
                const saved=await defaults()??defaultCrew(teamAgents.find(a=>installed.includes(a))??"codex");
                setAssignments(m.jobs.map(()=>saved.builder));setReview(crew.planner);
              } catch(e){toast.error((e as Error).message);}
            }}/>}
          {m.jobs.map((job,i)=><details key={i} className="desk-job">
            <summary>
              <span className="mission-number">{job.state==="done"?<Check size={14}/>:i+1}</span>
              <span className="min-w-0 flex-1 truncate">{job.revision==="scope"?"Scope change · ":job.revision?"Repair · ":job.addedByPlanner&&"Follow-up · "}{brief(job.title)}</span>
              <span className="mission-note capitalize">{states[i]}{job.state==="built"&&" · integration"}</span><ChevronRight size={15}/>
            </summary>
            <div className="space-y-2 px-2 pb-3">
              <p className="mission-note">{assignmentLabel(assignments[i]??crew.builder)} · {job.size&&job.size+" · "}{job.depends.length?"After "+job.depends.map(d=>"#"+d).join(", "):"Independent"} {job.commit&&" · "+job.commit.slice(0,8)}</p>
              <p className="whitespace-pre-wrap break-words">{job.title}</p>
              {job.setup&&<p className="mission-note">{job.setup}</p>}
              {job.reason&&<p className="mission-note break-words">Why this builder was added · {job.reason}</p>}
              {job.error&&<pre>{job.error} {job.path}</pre>}
              {job.report&&<details><summary>Builder report</summary><pre>{job.report}</pre></details>}
              <button className="text-xs text-primary" onClick={()=>inspect("Builder "+(i+1))}>Builder activity →</button>
            </div>
          </details>)}
          <details><summary className="mission-note">Full objective</summary><p className="whitespace-pre-wrap break-words">{m.goal}</p></details>
        </div>
      </section>
      <section hidden={page!=="Checks"} className="space-y-3">
        <h3>{mode==="code"?"Automated checks":checkLabel} · {checkText}</h3>
        <p>{checkPlan[mode]}</p>
        {issue&&<div className="desk-warning"><TriangleAlert size={16}/><span>{problem(issue)}</span></div>}
        {recovery}
        {m.events.filter(e=>e.role==="QA"&&e.head===m.head&&e.checks).reverse().map(e=><details key={e.runId}><summary>Before retry · {new Date(e.time).toLocaleString()}</summary><Results id={m.id} checks={e.checks??[]} api="/api/missions"/></details>)}
        {canCheck&&<div className="rounded-lg border p-3">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <Choice label="Browser flow" value={String(flow)} items={Object.fromEntries(m.jobs.flatMap((j,i)=>j.report?[[String(i),"Builder "+(i+1)+(j.report.includes("```deck-browser")?"":" · page only")]]:[]))} change={v=>setFlow(Number(v))}/>
            <Button disabled={busy} onClick={async()=>{
              retest(true);
              try {await send({id:m.id,action:"recheck",job:flow});} finally {retest(false);}
            }}>{retesting?"Running Chrome…":"Rerun browser checks"}</Button>
          </div>
          <p className="mission-note mt-2">Starts a local preview and Chrome on the saved branch. No agents run. Review and approval stay unchanged.</p>
        </div>}
        {m.recheck&&<p className="mission-note">Last browser run · Builder {m.recheck.job+1} · {new Date(m.recheck.time).toLocaleString()}</p>}
        {!checks.length&&<p className="mission-note">{m.resolvedMode==="code"?"No automated tests in code review mode.":"Results appear here as checks finish."}</p>}
        <Results id={m.id} checks={checks} api={"/api/missions"+(m.recheck?"?retry="+m.recheck.id:"")}/>
        {m.recheck&&<details><summary>Original checks at review</summary><Results id={m.id} checks={m.checks??[]} api="/api/missions"/></details>}
      </section>
      <section hidden={page!=="Review"} className="space-y-3">
        <h3>Code review · {reviewText}</h3>
        <div className="space-y-1 rounded-lg border p-3">
          <strong>{assignmentLabel(reviewAssignment)} · Read-only</strong>
          <p>The reviewer checks every planned task against the combined code, your objective and check results. It cannot edit the code.</p>
          <button className="text-left text-primary" onClick={()=>go("Checks")}>{checkLabel} · {checkPlan[mode]} →</button>
        </div>
        <p>{counts} · Project checks · {checkText} · {coverage}</p>
        {issue&&<p className="desk-warning">{problem(issue)}</p>}
        {setup&&recovery}
        {m.review&&<>
          {delta&&<strong>{delta}</strong>}
          {items.length>0&&<ol className="list-decimal space-y-2 pl-5">{items.map((f,i)=><li className="break-words" key={i}>
            {f.id&&<small className="mission-note block">{[f.id,f.status==="new"?"Newly found":"Still open",f.severity,f.location].filter(Boolean).join(" · ")}</small>}{f.title}
          </li>)}</ol>}
          <details open={!items.length}><summary>Full review · {assignmentLabel(reviewAssignment)}</summary><pre>{m.review}</pre></details>
        </>}
        {reviews.length>0&&<details className="space-y-2 rounded-lg border p-3">
          <summary>Review history · {reviews.length} earlier</summary>
          {reviews.map((r,i)=><details key={r.runId??i}>
            <summary>{new Date(r.time).toLocaleString()} · {r.head?.slice(0,8)} {r.text.split("\n")[0]}</summary>
            {r.checks&&<p className="mission-note">{r.checks.map(c=>c.name+" "+c.status).join(" · ")}</p>}
            <pre>{r.text}</pre>
          </details>)}
        </details>}
        <div className="rounded-lg border p-3">
          <p className="break-all font-mono text-xs">{m.branch} · {m.head?.slice(0,8)||m.base.slice(0,8)}</p>
          <p className="mission-note mt-1">Mission work lives on this branch. Approval only records a decision in Agent Deck.</p>
          <details className="mt-2"><summary>Files and worktree</summary><pre>{m.cwd}{"\n"}Base {m.base.slice(0,10)}{"\n"}{m.workspace}{"\n"}{m.diff||"No combined changes yet."}</pre></details>
          {finished&&<Button className="mt-2" variant="outline" size="sm" onClick={()=>patch?setPatch(""):showPatch()}>{patch?"Hide diff":"View combined diff"}</Button>}
          {patch&&<pre>{patch}</pre>}
        </div>
        {finished&&<ProjectMemory key={m.id} cwd={m.cwd} lesson={m.lesson} setBusy={setMemoryBusy}/>}
        {m.memory&&<details><summary>Project notes used for this mission</summary><pre>{m.memory}</pre></details>}
      </section>
      <section hidden={page!=="Board"}>
        <MissionBoard mission={m} linked posts={posts} update={update}/>
      </section>
      {approved&&page==="GitHub"&&<MissionDelivery mission={m}/>}
      <section hidden={page!=="Activity"}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button type="button" className="text-sm font-medium text-primary" onClick={()=>{
            go("Overview");
            requestAnimationFrame(()=>content.current?.querySelector<HTMLButtonElement>(".living-tools [aria-pressed=true]")?.focus());
          }}>← Back to village</button>
          {role&&<Button variant="ghost" size="sm" onClick={()=>inspect("")}>Show all</Button>}
        </div>
        <h3 id="mission-activity" tabIndex={-1}>{role||"All agents"} · Activity</h3>
        {role&&page==="Activity"&&<MissionTrace mission={village} role={role}/>}
        <h4>Activity log</h4>
        <p className="mission-note my-2">Planner · {assignmentLabel(crew.planner)} / Reviewer · {assignmentLabel(reviewAssignment)}</p>
        <p className="mission-note">{total?total.toLocaleString()+" reported tokens":"Token usage unavailable"} · {costs.length?"$"+costs.reduce((n,e)=>n+(e.cost||0),0).toFixed(3)+" across "+costs.length+" calls":"Cost unavailable"}</p>
        {!events.length&&<p className="mission-note">No log entries yet.</p>}
        {events.slice().reverse().map((event,i)=><details className="border-b py-1" key={events.length-i}>
          <summary className="truncate">{event.role} · {new Date(event.time).toLocaleTimeString()} · {event.text.slice(0,65)}</summary>
          <pre>{event.text}</pre>
        </details>)}
      </section>
    </div>
    <div className="desk-footer">
      {decision?<div className="space-y-2">
        {decision==="fix"?<>
          <Choice label="Request changes" value={revision} items={{repair:"Fix findings",scope:"Change scope"}} change={setRevision}/>
          <Textarea className="max-h-32" aria-label="Changes to request" value={guidance} onChange={e=>setGuidance(e.target.value)} placeholder="What should the builder change?"/>
          {guidance.length>64000&&<p role="alert">Shorten this request to 64,000 characters. Nothing has been sent.</p>}
          <p className="mission-note">One new builder handles the entire request. Completed tasks stay done. {mode==="testing"||mode==="full"?"Project checks run again. ":""}A fresh review of the combined branch can uncover older issues. Uses CLI quota. Browser QA is off.</p>
        </>:decision==="approve"?<>
          <strong>{unresolved?"Approve with unresolved issues?":"Record local approval?"}</strong>
          <p className="mission-note">Saves your decision for {m.head?.slice(0,8)}. Your working branch and installed app stay unchanged. Nothing is pushed.</p>
        </>:<><strong>Reopen this review?</strong><p className="mission-note">Removes the approval and lets you request fixes. Keeps all commits. No agents start.</p></>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" disabled={busy} onClick={()=>decide("")}>Cancel</Button>
          <Button className="mission-gold" disabled={disabled||(decision==="fix"&&(!guidance.trim()||guidance.length>64000))} onClick={()=>command(decision==="fix"?"resume":decision)}>
            {decision==="fix"?"Start revision":decision==="approve"?"Confirm approval":"Confirm reopen"}
          </Button>
        </div>
      </div>:<>
        {planned&&<label className="mission-note flex items-start gap-2">
          <input type="checkbox" className="mt-0.5" checked={dynamic} onChange={e=>setDynamic(e.target.checked)}/>
          <span>Allow a new builder only when essential work needs a separate context. Up to {followUpLimit} extra, one at a time. Uses extra CLI quota ({assignmentLabel(crew.builder)}).</span>
        </label>}
        {canResume&&!ready&&<details><summary className="mission-note">Add guidance</summary><Textarea aria-label="Mission guidance" placeholder="Optional guidance for the next stage…" maxLength={4000} value={guidance} onChange={e=>setGuidance(e.target.value)}/></details>}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {memoryBusy&&<button className="mission-note mr-auto underline" onClick={()=>go("Review")}>Save or discard project notes</button>}
          {active&&<>
            <Button disabled={busy||m.stopping} variant="outline" onClick={()=>command("stop")}>Stop</Button>
            {["running","verifying"].includes(m.status)&&<Button disabled={busy||m.pausing||m.stopping} onClick={()=>command("pause")}>Pause after stage</Button>}
          </>}
          {canResume&&!ready&&<Button className="mission-gold" disabled={disabled||!validRoles} onClick={()=>command("resume")}>
            {planned?"Approve plan & start":m.status==="failed"?"Retry":"Resume"}
          </Button>}
          {approved&&<Button disabled={disabled} variant="outline" onClick={()=>decide("reopen")}>Reopen review</Button>}
          {approved&&page!=="Review"&&page!=="GitHub"&&<Button variant="outline" onClick={()=>go("Review")}>{changes?"See findings":"View changes"}</Button>}
          {approved&&page!=="GitHub"&&<Button className="mission-gold" onClick={()=>go("GitHub")}>GitHub →</Button>}
          {ready&&<>
            <Button disabled={disabled} className={unresolved&&!setup?"mission-gold":""} onClick={()=>{if(!guidance)setGuidance(suggestion);decide("fix");}}>Request changes</Button>
            <Button disabled={disabled} variant={unresolved?"outline":"default"} className={unresolved?"":"mission-gold"} onClick={()=>decide("approve")}>Approve locally</Button>
          </>}
        </div>
      </>}
    </div>
  </div>;
}

export function Missions({close,installed,home,folder,initial,monitor,objective}:{objective?:string;initial:string;monitor:ReturnType<typeof useMissionHistory>;close:()=>void;installed:AgentId[];home:string;folder?:string}) {
  const [view,setView]=useState(initial);
  const {history,waiting,running,unavailable}=monitor;
  const [mission,setMission]=useState<Mission>();
  const [board,setBoard]=useState<{id:string;posts:Post[]}>({id:"",posts:[]});
  const currentView=useRef(view);
  useEffect(()=>{currentView.current=view;},[view]);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [role,setRole]=useState("");
  const [page,setPage]=useState<Page>(initial!=="list"&&monitor.history.find(item=>item.id===initial)?.questions?.length?"Board":"Overview");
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
      if(!["recheck","retryChecks"].includes((body as {action:string}).action))setPage("Overview");
      document.querySelector(".mission-panel")?.scrollTo(0,0);
    } catch(e) {setError((e as Error).message);}
    finally {setBusy(false);}
  }
  function open(v:string) {setPage(monitor.history.find(item=>item.id===v)?.questions?.length?"Board":"Overview");setRole("");setError("");setView(v);}
  const [classic,setClassic]=useState(false);
  function inspect(r:string) {
    setRole(r);setPage("Activity");
    requestAnimationFrame(()=>document.getElementById("mission-activity")?.focus({preventScroll:true}));
    document.querySelector(".mission-scroll")?.scrollTo(0,0);
  }
  return <Dialog open onOpenChange={v=>{if(!v)close();}}>
    <DialogContent className={"mission-panel task-launcher max-h-[94dvh] gap-0 p-0 "+(m?"mission-selected overflow-hidden sm:max-w-[1100px]":"overflow-y-auto sm:max-w-[820px]")}>
      <div className="flex items-center justify-between gap-2 py-3 pr-12 pl-4">
        <DialogTitle className="flex min-w-0 items-center gap-2">
          {view==="list"?<MapIcon size={22}/>:<button aria-label="Mission list" onClick={()=>open("list")}><ArrowLeft size={20}/></button>}
          <span className="truncate">{view==="new"?"New mission":m?brief(m.goal):"Missions"}</span>
        </DialogTitle>
        <DialogDescription className="sr-only">Plan, run and inspect isolated coding missions.</DialogDescription>
        {view==="list"&&<Button className="mission-gold" size="sm" onClick={()=>open("new")}><Plus/>New mission</Button>}
        {m&&<span className="mission-note shrink-0">{m.status==="approved"?"Approved locally":missionLabels[m.status]}</span>}
      </div>
      {m?<Board classic={classic} setClassic={setClassic} key={m.id+m.status} {...{m,busy,send,role,inspect,installed,page,setPage,error}}
        posts={board.id===m.id?board.posts:[]} update={posts=>{if(currentView.current===m.id)setBoard({id:m.id,posts});}}/>:<>
      <Village classic={classic} setClassic={setClassic} posts={[]} inspect={inspect} showQuestion={()=>{}}/>
      <div className="min-w-0 p-5" key={view}>
        {error&&<p className="mb-3" role="alert">{error}</p>}
        {view==="new"?<Launch {...{installed,folder,home,busy,send,objective}}/>:view==="list"?<>
          {unavailable&&<p role="alert">Mission history unavailable. Check your local server.</p>}
          {!!history.length&&<p className="mission-note">{waiting} need attention · {running} running</p>}
          {history.length===0&&!error&&!unavailable&&<div className="space-y-3 py-3 text-center">
            <h3>Give your party a goal</h3>
            <p className="mission-note">Approve a plan, follow your builders and review one combined branch.</p>
            <Button className="mission-gold" onClick={()=>open("new")}>Plan your first mission</Button>
          </div>}
          {history.map(item=><button key={item.id} className="flex w-full items-center gap-3 border-b py-3 text-left hover:text-primary" onClick={()=>open(item.id)}>
            <Companion id={item.id}/><span className="min-w-0 flex-1 truncate">{brief(item.goal)}<small className="mission-note block truncate">{item.branch} · {item.completed??0}/{item.total??0} tasks {item.verdict&&" · At review · "+item.verdict}</small></span>
            <span className={needsAttention(item)?"text-xs font-semibold text-primary":"text-xs"}>{item.questions?.length?"Question pending":item.status==="approved"?"Approved locally":missionLabels[item.status]}</span><ChevronRight size={15}/>
          </button>)}
        </>:"Loading…"}
      </div></>}
    </DialogContent>
  </Dialog>;
}
