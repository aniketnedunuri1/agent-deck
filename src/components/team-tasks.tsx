"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, CircleAlert, Loader, Plus, Square } from "lucide-react";
import { toast } from "sonner";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { VerificationReport } from "./verification-report";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { agentInfo } from "@/lib/types";
import { runningTeam, teamLabels, type TeamTask } from "@/lib/teams";

export async function teamRequest(body?: object, id?: string) {
  const res = await fetch("/api/teams" + (id ? "?id=" + encodeURIComponent(id) : ""), {
    headers: {"x-agent-deck":"1", "content-type":"application/json"},
    ...(body && {method:"POST", body:JSON.stringify(body)}),
  });
  const result = await res.json();
  if (!res.ok) throw new Error(result.error || "Could not update team task.");
  return result;
}

export function useTeamHistory(enabled=true) {
  const [tasks, setTasks] = useState<TeamTask[]>([]);
  const [error, setError] = useState("");
  const previous = useRef(new Set<string>());
  const refresh = useCallback(async () => {
    try {
      const result = await teamRequest();
      const tasks: TeamTask[] = result.tasks;
      for (const task of tasks) {
        if (previous.current.has(task.id) && !runningTeam(task))
          toast(teamLabels[task.status], {description:task.prompt.slice(0,100)});
      }
      previous.current = new Set(tasks.filter(runningTeam).map(t=>t.id));
      setTasks(tasks);
      setError("");
    } catch { setError("Unable to refresh team tasks."); }
  }, []);
  const active = tasks.some(runningTeam);
  useEffect(() => {
    if (!enabled) return;
    const first = setTimeout(refresh, 0);
    const timer = setInterval(refresh, active ? 2500 : 15000);
    return () => { clearTimeout(first); clearInterval(timer); };
  }, [refresh,active,enabled]);
  return {tasks,error,refresh};
}

export function TeamTasks({selected,select,history,create}:{
  selected: string;
  select:(id:string)=>void;
  history:ReturnType<typeof useTeamHistory>;
  create:()=>void;
}) {
  const {tasks, error, refresh} = history;
  const summary = tasks.find(t=>t.id === selected);
  const [detail,setDetail] = useState<TeamTask>();
  const [problem,setProblem] = useState("");
  const [changes,setChanges] = useState<string>();
  const [busy,setBusy] = useState(false);
  const task = detail?.id === selected ? detail : undefined;
  useEffect(()=>{
    if (selected === "list") return;
    let stale = false;
    teamRequest(undefined,selected).then(({task})=>{
      if (!stale) { setDetail(task); setProblem(""); }
    }).catch(()=>{if (!stale) setProblem("Could not load this task.");});
    return ()=>{stale=true};
  },[selected,summary?.status,summary?.updated]);

  async function act(action: "stop" | "approve" | "retry" | "revise") {
    if (busy || !task) return;
    if (action === "approve" && (task.verdict === "Changes required" || task.verdict === "Incomplete") &&
      !confirm("Verification did not fully pass. Mark this task approved anyway?")) return;
    if (action === "stop" && !confirm("Stop this task? Any edits already made will stay in the folder.")) return;
    setBusy(true);
    try {
      const result = await teamRequest({action,id:task.id,feedback:changes});
      setChanges(undefined);
      if (action === "retry" || action === "revise") select(result.task.id);
      await refresh();
    } catch(e) {toast.error(e instanceof Error ? e.message : "Action failed");}
    finally {setBusy(false);}
  }

  return <Dialog open onOpenChange={open=>{if (!open) select("");}}>
    <DialogContent className="team-panel max-h-[88dvh] overflow-auto sm:max-w-2xl">
      <div className="flex items-center justify-between gap-3 pr-8">
        <DialogTitle className="flex items-center gap-2">
          {selected !== "list" && <button onClick={()=>{setChanges(undefined);select("list");}} aria-label="All team tasks"><ArrowLeft size={19}/></button>}
          Team tasks
        </DialogTitle>
        <Button size="sm" onClick={create}><Plus/>New team task</Button>
      </div>
      <DialogDescription>
        {selected === "list" ? "One agent builds. A second checks the result. You decide what to keep." :
          task ? task.cwd : "Loading task…"}
      </DialogDescription>
      {(error || (selected !== "list" && problem)) && <p role="alert">{error || problem}</p>}
      {selected === "list" ? (
        <div className="grid gap-2">
          {!error && tasks.length === 0 && <p className="rounded-lg border border-dashed p-6 text-center text-muted-foreground">No team tasks yet. Add a reviewer to your next task.</p>}
          {tasks.map(t=><button key={t.id} className="grid min-w-0 gap-1 rounded-lg border p-3 text-left hover:bg-accent" onClick={()=>select(t.id)}>
            <span className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>{t.cwd.split("/").pop()} · {new Date(t.created).toLocaleString()}</span>
              <strong className="text-foreground">{t.status==="ready" && t.verdict ? t.verdict : teamLabels[t.status]}</strong>
            </span>
            <strong className="truncate">{t.prompt}</strong>
            <span className="flex items-center gap-2 text-xs">{agentInfo(t.builder).label} <ArrowRight size={14}/> {agentInfo(t.reviewer).label}</span>
          </button>)}
        </div>
      ) : task && <>
        <div className="flex flex-wrap items-center gap-2">
          <strong role="status" className="mr-auto flex items-center gap-2">
            {runningTeam(task) ? <Loader className="size-4 motion-safe:animate-spin"/> :
              task.status === "failed" ? <CircleAlert size={16}/> : task.status === "cancelled" ? <Square size={14}/> : <Check size={16}/>}
            {teamLabels[task.status]}
          </strong>
          {runningTeam(task) && <Button variant="destructive" disabled={busy || task.status==="stopping"} onClick={()=>act("stop")}>Stop task</Button>}
          {task.build && (task.status==="failed" || task.status==="cancelled") &&
            <Button disabled={busy} onClick={()=>act("retry")}>{task.resolvedMode && task.resolvedMode !== "code" ? "Retry checks and review" : "Retry review only"}</Button>}
          {task.status==="ready" && changes === undefined && <>
            <Button variant="outline" disabled={busy} onClick={()=>setChanges([task.review,...(task.checks ?? []).filter(c=>c.status!=="passed").map(c=>c.name+" · "+c.status+"\n"+c.detail)].join("\n\n").slice(0,32000))}>Request changes</Button>
            <Button disabled={busy} onClick={()=>act("approve")}>Mark approved</Button>
          </>}
        </div>
        <p className="max-h-36 overflow-auto whitespace-pre-wrap rounded-lg bg-muted p-3">{task.prompt}</p>
        <VerificationReport key={task.id} task={task}/>
        {task.feedback && <details><summary className="cursor-pointer">Requested changes</summary><p className="whitespace-pre-wrap">{task.feedback}</p></details>}
        {task.status === "ready" && changes !== undefined && <div className="grid gap-2">
          <label htmlFor="team-changes">Edit the findings to send back to the builder. This starts another build and review in the same folder.</label>
          <Textarea id="team-changes" value={changes} maxLength={32000} className="max-h-48" onChange={e=>setChanges(e.target.value)}/>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={()=>setChanges(undefined)}>Cancel</Button>
            <Button disabled={busy || !changes.trim()} onClick={()=>act("revise")}>Run another pass</Button>
          </div>
        </div>}
        {task.error && <p role="alert" className="whitespace-pre-wrap text-destructive">{task.error}</p>}
        {(["builder","reviewer"] as const).map(role=>{
          const build = role === "builder";
          const text = build ? task.build : task.review;
          const active = task.status === (build ? "building" : "reviewing");
          const label = text ? "Report ready" : active ? "Working" : runningTeam(task) ? "Pending" : "No report";
          return <details key={task.id+role+!!text} open={!!text && (!build || !task.review)} className="rounded-lg border p-3">
            <summary className="cursor-pointer font-medium">{build?"1. Builder":"2. Reviewer"} · {agentInfo(task[role]).label}
              <span className="ml-2 text-xs text-muted-foreground">{label}</span></summary>
            {text && <div className="prose-chat mt-3 text-sm leading-relaxed">
              <ReactMarkdown remarkPlugins={[remarkGfm]} components={{img:()=>null,a:({children})=><span>{children}</span>}}>{text}</ReactMarkdown>
            </div>}
          </details>;
        })}
        <p className="text-xs text-muted-foreground">The builder works directly in this folder. Approval records your decision in Agent Deck. It does not commit or push changes.</p>
      </>}
    </DialogContent>
  </Dialog>;
}
