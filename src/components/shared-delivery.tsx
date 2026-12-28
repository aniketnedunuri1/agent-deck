"use client";

import { GitPullRequest } from "lucide-react";
import { useState } from "react";
import type { Repository, Save, Task } from "@/lib/residents";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";

export function SharedDelivery({task,project,repository,save,busy}:{
  task:Task; project:string; repository:Repository; save:Save; busy:boolean;
}) {
  const [open,show]=useState(false);
  const [confirmation,type]=useState("");
  const op=task.transfer?.delivery ? task.transfer : undefined;
  const pending=op && op.stage!=="done";
  const review=op?.review;
  async function decide(decision:string) {
    const ok=await save({action:"handoff",thread:task.thread,taskId:task.id,project,routeRevision:task.routeRevision!,
      decision,operationId:op?.id,tree:review?.tree,commit:op?.commit,confirmation:decision==="main"?confirmation:undefined,
      destination:["main","merge"].includes(decision)?repository.branch:op?.branch});
    if (ok) {type(""); if (decision==="cancel") show(false);}
  }
  return <>
    <Button variant="ghost" size="icon-sm" title="Deliver changes" aria-label="Deliver changes"
      className="app-no-drag" onClick={()=>show(true)}><GitPullRequest className={pending?"text-primary":""}/></Button>
    <Dialog open={open} onOpenChange={show}>
      <DialogContent className="max-h-[90dvh] overflow-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Deliver changes</DialogTitle>
          <DialogDescription>{repository.name} · {task.execution==="local"?"Local":"Cloud"} · {repository.branch}</DialogDescription>
        </DialogHeader>
        {!pending && <p className="text-sm">Pause project work and send the filtered diff to your private Deck for review. A branch and pull request let required checks run before merging.</p>}
        {op && <div className="grid min-w-0 gap-2 text-sm">
          {review && <>
            <p>Source {review.branch} · {review.head.slice(0,12)}<br/>Base {repository.branch} · {review.remote.slice(0,12)}</p>
            <p>Latest turn · {op.tests?.join(", ") || "No recorded test results"}</p>
            <code className="break-all">{op.branch}</code>
            {!!review.diff && <pre className="max-h-[32dvh] overflow-auto rounded bg-muted p-3 text-xs">{review.diff}</pre>}
            {!review.files.length && <p>No changes to deliver.</p>}
          </>}
          {op.commit && <code className="break-all">Commit {op.commit}</code>}
          {op.number && <a className="underline" href={`https://github.com/${repository.name}/pull/${op.number}`} target="_blank" rel="noreferrer">Pull request #{op.number}</a>}
          {op.checks?.map((c,i)=><p key={i}>{c}</p>)}
          <p role="status">{op.error || (op.interrupted ? "Worker interrupted. Confirm it stopped before recovery." :
            op.stage==="done" ? (op.main ? "Pushed to main." : "Merged "+op.merged)+ " Mac checkout unchanged." :
            op.stage==="committed" ? "Saved on a separate local branch. No push yet." :
            op.stage==="pushed" ? "Branch pushed. Mac checkout unchanged." :
            op.stage==="opened" ? "Check the pull request before merging." :
            op.stage==="review" ? "Commit only if every listed change belongs to this task." : "Waiting for the worker")}</p>
          {op.stage==="committed" && op.allowMain && <details>
            <summary>Direct push to main</summary>
            <label className="my-2 block">Type push main to authorize this commit on {repository.name}
              <Input value={confirmation} onChange={e=>type(e.target.value)}/>
            </label>
            <Button variant="destructive" disabled={busy || confirmation!=="push main"} onClick={()=>decide("main")}>Push to main</Button>
          </details>}
        </div>}
        <DialogFooter className="flex-wrap">
          {!pending ? <Button disabled={busy || repository.revoked} onClick={()=>decide("previewDelivery")}>Review diff</Button> :
            op.interrupted ? <Button disabled={busy} onClick={()=>decide("recover")}>Confirmed stopped · Recover</Button> : <>
              <Button variant="outline" disabled={busy || op.busy} onClick={()=>decide("cancel")}>End review</Button>
              {op.stage==="review" && !!review?.files.length && <Button disabled={busy} onClick={()=>decide("commit")}>Commit snapshot</Button>}
              {op.stage==="committed" && <Button disabled={busy} onClick={()=>decide("push")}>Push branch</Button>}
              {op.stage==="uncertain" && <Button disabled={busy} onClick={()=>decide("verify")}>Check remote result</Button>}
              {op.stage==="pushed" && <Button disabled={busy} onClick={()=>decide("pr")}>Create pull request</Button>}
              {op.stage==="opened" && <>
                <Button disabled={busy} onClick={()=>decide("checks")}>Refresh checks</Button>
                <Button disabled={busy || !op.ready} onClick={()=>decide("merge")}>Merge into {repository.branch}</Button>
              </>}
            </>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}
