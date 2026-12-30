"use client";

import { useState } from "react";
import { Pause } from "lucide-react";
import type { Save, Task, Turn } from "@/lib/residents";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { canSend } from "./resident-sessions";

export function InterruptedWrite({ task, project, turns, busy, save }: {
  task: Task; project: string; turns: Turn[]; busy: boolean; save: Save;
}) {
  const [open, setOpen] = useState(false);
  const [checked, setChecked] = useState(false);
  const review = task.recovery;
  if (!review) return null;
  const host = review.host === "local" ? "your Mac" : "Cloud";
  if (review.other) return <p role="status" className="border-b px-4 py-2 text-sm">
    Another task paused this project. Open the interrupted task on {host} to review its changes.
  </p>;
  const turn = turns.find(item => item.id === review.turnId);
  return <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-4 py-2 text-sm">
    <span role="status" className="flex items-center gap-2">
      <Pause className="size-4" />{review.isolated ? "Task" : "Project"} paused after an interrupted edit
    </span>
    {!review.attempt ? <p className="text-xs text-muted-foreground">
      The worker hasn’t confirmed it stopped. The host operator must check {host} before unlocking.
    </p> : <>
      <Button type="button" size="sm" variant="outline" onClick={() => { setChecked(false); setOpen(true); }}>
        Review &amp; resume
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Review interrupted edit</DialogTitle>
            <DialogDescription>Resuming keeps all files as they are. The interrupted request won’t run again.</DialogDescription>
          </DialogHeader>
          <div className="space-y-2 rounded-lg border p-3 text-sm">
            <p className="font-medium wrap-anywhere">{task.title} · {host}</p>
            {turn && <p className="line-clamp-4 wrap-anywhere">{turn.prompt}</p>}
            {review.head && <p className="font-mono text-xs">HEAD {review.head.slice(0,12)}</p>}
            <p>{review.changed == null ? "No final Git status is available. Check the workspace on its host." :
              `${review.changed} changed ${review.changed === 1 ? "file" : "files"} at the last check. This can include earlier edits and excludes ignored files.`}</p>
          </div>
          {review.queued > 0 && <p role="alert" className="text-sm">
            Resuming may start {review.queued} queued {review.queued === 1 ? "request" : "requests"}. Stop any you don’t want first.
          </p>}
          <label className="flex items-start gap-2 text-sm">
            <input className="mt-1" type="checkbox" checked={checked} onChange={event => setChecked(event.target.checked)} />
            I’ve checked that the edit stopped and want to keep the workspace as it is.
          </label>
          {!canSend(task) && <p className="text-sm">Take control of this task before resuming.</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>Keep paused</Button>
            <Button type="button" disabled={!checked || busy || !canSend(task)} onClick={async () => {
              if (!review.attempt || !task.routeRevision) return;
              if (await save({action:"resumeWrite", thread:task.thread, taskId:task.id, project,
                controlRevision:task.control?.revision, routeRevision:task.routeRevision,
                turnId:review.turnId, attempt:review.attempt, queued:review.queued, confirmed:true})) setOpen(false);
            }}>Keep changes &amp; resume</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>}
  </div>;
}
