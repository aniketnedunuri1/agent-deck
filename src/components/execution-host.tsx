"use client";

import { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Button } from "./ui/button";
import { Cloud, Laptop } from "lucide-react";
import type { Execution, Repository, Routing, SharedProject, Task, Save } from "@/lib/residents";
import { cn } from "@/lib/utils";

export function HostChoice({value, change, available, compact, busy}: {
  value?: Execution; change: (where: Execution) => void; available: boolean; compact?: boolean; busy?: boolean;
}) {
  return <div className="app-no-drag flex shrink-0 items-center gap-2 text-xs">
    {!compact && <span className="shrink-0 text-muted-foreground">Run on</span>}
    <div role="group" aria-label="Execution location" className="flex gap-0.5 rounded-lg bg-muted/60 p-0.5">
      {(["local","cloud"] as const).map(host => {
        const Icon = host === "local" ? Laptop : Cloud;
        const title = host === "local" ? "Local" : "Cloud";
        const unavailable = host === "local" && !available;
        return <button key={host} type="button" disabled={busy || unavailable}
          title={unavailable ? "Pair this project on your Mac first" : title}
          aria-label={title} aria-pressed={host === value} onClick={() => change(host)}
          className={cn("flex h-7 items-center gap-1 rounded-md px-2 text-muted-foreground disabled:opacity-50",
            value === host && "bg-background text-foreground shadow-sm")}>
          <Icon className="size-3.5"/><span className={compact ? "hidden sm:inline @max-[520px]/detail:hidden @max-[550px]/chat:hidden" : undefined}>{title}</span>
        </button>;
      })}
    </div>
    {!compact && !available && <span className="text-muted-foreground">Pair on Mac first</span>}
  </div>;
}

export function hostStatus(data: Routing, task: Task, provider?: string) {
  if (task.execution !== "local") return;
  if (task.device !== data.mac?.device) return "Mac access revoked";
  if (!data.mac?.online) return "Waiting for Mac";
  if (!data.mac.capabilities.some(c=>c.projectId===task.projectId && c.provider===provider))
    return "Provider unavailable on Mac";
}


export function TaskHost({task,project,save,busy,available,empty,projectName,linked,repositories=[]}: {
  projectName?: string; linked:boolean; repositories?:Repository[];
  task: Task; project:string; save:Save; busy:boolean; available:boolean; empty:boolean;
}) {
  const [open,show]=useState(false);
  const [destination,choose]=useState<Execution>();
  const [selected,select]=useState<Repository>();
  const [consent,approve]=useState(false);
  const op=task.transfer?.delivery ? undefined : task.transfer;
  const active=op && op.stage!=="done";
  const target=active ? op.target : destination;
  const connect=!linked && task.execution==="local" && target==="cloud";
  const route={thread:task.thread,project,taskId:task.id,routeRevision:task.routeRevision!};
  async function decide(decision:string) {
    if (await save({action:"handoff",...route,execution:target,decision,
      ...(connect && decision==="begin" && {repository:selected,consent}),operationId:op?.id,tree:op?.review?.tree})) {
      if (decision==="cancel") show(false);
    }
  }
  return <>
    <HostChoice compact value={task.execution} busy={busy} available={available} change={execution=>{
      if (task.execution===execution && !active) return;
      if (empty && !active) {void save({action:"chooseHost",...route,execution});return;}
      select(undefined);approve(false);choose(execution);show(true);
    }}/>
    {active && <button className="app-no-drag text-xs text-primary" onClick={()=>show(true)}>Review</button>}
    <Dialog open={open} onOpenChange={show}>
      <DialogContent className="max-h-[90dvh] overflow-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{op?.stage==="done" && op.target===destination ? "Location updated" : "Move task to "+(target==="local"?"Local":"Cloud")}</DialogTitle>
          <DialogDescription>You can reopen the same task on another device without moving it. Files do not sync automatically. Pause project work during review. Finish or cancel queued turns first. Unpublished changes stay on the source unless you approve a transfer.</DialogDescription>
        </DialogHeader>
        {connect && <div className="grid gap-3 text-sm">
          <p>Stay Local or connect a GitHub repository to {projectName}. The server project must be empty. No Mac files are uploaded by connecting.</p>
          {repositories.length ? <>
            <label className="grid gap-1">GitHub repository
              <select className="h-10 w-full rounded-lg border bg-background px-2" disabled={busy} value={selected?.id ?? ""}
                onChange={event=>{select(repositories.find(r=>r.id===Number(event.target.value)));approve(false);}}>
                <option value="">Choose repository</option>
                {repositories.map(r=><option key={r.id} value={r.id}>{r.name} · {r.branch}</option>)}
              </select>
            </label>
            {selected && <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-1" checked={consent} onChange={e=>approve(e.target.checked)}/>
              Allow the private server to fetch and keep {selected.name} for all Cloud tasks in {projectName}. Cancelling the move keeps this connection.
            </label>}
          </> : <p>Ask the operator to approve a repository before connecting.</p>}
        </div>}
        {target==="local" && <p className="text-sm">Continuing authorizes a fast-forward only on a matching Mac checkout without overlapping changes. Conflicts stop the move.</p>}
        {active && <div className="grid gap-2 text-sm">
          <strong>{op.repo.name} · {op.repo.branch}</strong>
          {op.review && <>
            <p>Source {op.review.branch} at {op.review.head.slice(0,12)} · Published {op.review.remote.slice(0,12)}</p>
            <p>{op.review.commits.length} unpublished commits stay on the source. A transfer publishes one snapshot of the listed changes to <code className="break-all">{op.branch}</code>.</p>
            <pre className="max-h-40 overflow-auto rounded bg-muted p-2 text-xs">{op.review.files.join("\n") || "No changes to transfer"}</pre>
            {!!op.review.commits.length && <details><summary>Source commits</summary><pre className="overflow-auto text-xs">{op.review.commits.join("\n")}</pre></details>}
          </>}
          {op.commit && <code className="break-all">{op.commit}</code>}
          <p role="status">{op.error || (op.interrupted ? "Worker interrupted. Check that the old process stopped before recovery." :
            op.stage==="inspect" ? "Waiting for the source worker" : op.stage==="prepare" ? "Verifying destination" :
            op.stage==="review" ? "Review every file before publishing." : "Checking transfer branch")}</p>
        </div>}
        {!active && op?.stage==="done" && op.target===destination && <code className="break-all text-sm">{op.commit}</code>}
        <DialogFooter className="flex-wrap">
          {!active ? op?.stage==="done" && op.target===destination ? <Button onClick={()=>show(false)}>Done</Button> :
            connect ? <>
              <Button variant="outline" disabled={busy} onClick={()=>show(false)}>Stay Local</Button>
              <Button disabled={busy || !selected || !consent} onClick={()=>decide("begin")}>Connect and review</Button>
            </> : <Button disabled={busy} onClick={()=>decide("begin")}>Pause and review</Button> : <>
            {op.interrupted ? <Button disabled={busy} onClick={()=>decide("recover")}>Confirmed stopped · Recover</Button> : <>
              {op.stage==="uncertain" && <Button disabled={busy} onClick={()=>decide("recover")}>Check remote branch</Button>}
              <Button variant="outline" disabled={busy || op.busy} onClick={()=>decide("cancel")}>Cancel move</Button>
              {["inspect","review","failed"].includes(op.stage) && <Button disabled={busy || op.busy} onClick={()=>decide("latest")}>Use published revision</Button>}
              {op.stage==="review" && !!op.review?.files.length && <Button disabled={busy} onClick={()=>decide("transfer")}>Publish snapshot and move</Button>}
            </>}
          </>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}

export function CheckoutStatus({task,project,online,mac,empty}:{
  task:Task; project?:SharedProject; online:boolean; mac:Routing["mac"]; empty:boolean;
}) {
  const local=task.execution==="local";
  const repo=project?.repository;
  const disconnected=!project || repo?.revoked || (local && (mac?.device!==task.device || !mac?.grants.includes(task.projectId ?? "")));
  const offline=local ? !mac?.online : !online;
  const check=task.checkout;
  const state=disconnected ? "Disconnected" : offline ? "Offline" : !repo ? "No repository" :
    check ? undefined : empty && !local ? "Checkout pending" : "Unknown";
  return <details className="max-h-[32dvh] shrink-0 overflow-auto border-b bg-muted/25 px-3 py-2 text-xs wrap-anywhere">
    <summary className="cursor-pointer">
      <strong>{project?.name ?? "Project unavailable"}</strong> · {local ? "Local" : "Cloud"}
      {state && <span className="text-muted-foreground"> · {state}</span>}
      {repo && <span className="block pt-1">{repo.name} · Base <code>{repo.branch}</code>
        {check && !disconnected && <> · {offline ? "Last branch" : "Working branch"} <code>{check.branch}</code> · {check.changed} changed {check.changed===1?"file":"files"}</>}
      </span>}
    </summary>
    <div className="mt-2 grid gap-1 text-muted-foreground">
      {project && <div>Server project · <code>{project.folder}</code></div>}
      {check && !disconnected && <div>Last checked {new Date(check.checkedAt).toLocaleString()} · HEAD <code>{check.head}</code></div>}
      {check && !disconnected && <p>Changed files include uncommitted edits and untracked files. No comparison with the remote branch.</p>}
      {disconnected ? <p>Check the original folder, repository and host grants. This conversation stays here.</p> :
        <p>Open this chat on another device to continue on the same host. Moving work requires review. Files do not sync automatically.</p>}
    </div>
  </details>;
}
