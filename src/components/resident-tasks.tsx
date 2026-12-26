import { useState } from "react";
import { BookPlus, Copy, Flag, Plus, RefreshCcw } from "lucide-react";
import { toast } from "sonner";
import type { Fact, Save, Snapshot, Task, Turn } from "@/lib/residents";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { Textarea } from "./ui/textarea";

type Controls = { busy: boolean; save: Save };
type Navigation = { data: Snapshot; jump: (turn: Turn) => void };

const fields = [
  ["objective", "Objective"],
  ["progress", "Progress"],
  ["evidence", "Evidence"],
  ["decisions", "Pending decisions"],
  ["nextActions", "Next actions"],
] as const;

export function NativeSession({ task, data, pending, busy, save }: Controls & {
  task: Task; data: Snapshot; pending: boolean;
}) {
  // A poll or another tab can advance the thread during confirmation.
  const [review, setReview] = useState<Task>();
  const native = task.native;
  if (!native) return null;
  const blocked = native.state === "blocked";
  const changed = review && (review.native?.revision !== native.revision ||
    review.revision !== task.revision || review.latestTurnId !== task.latestTurnId);
  const latest = review && data.turns.find(t => t.id === review.latestTurnId)?.answer.slice(0, 1500);
  return <div className="mb-2 flex min-w-0 items-center justify-between gap-2 rounded-lg bg-muted px-2 py-1 text-xs">
    <p role="status" className="wrap-anywhere">{pending ? "Native task pending" : blocked
      ? "Thread unavailable. Review the checkpoint to continue." : "Continuing this task’s Codex thread"}</p>
    <Button size="xs" variant={blocked ? "default" : "ghost"} disabled={pending || busy}
      onClick={() => setReview(task)}><RefreshCcw />Fresh thread</Button>
    {review?.native && <Dialog open onOpenChange={open => { if (!open && !busy) setReview(undefined); }}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Start a fresh Codex thread?</DialogTitle>
          <DialogDescription>
            Your next run starts from the saved checkpoint. Agent Deck keeps this task’s chat and files.
            No previous request will run automatically.
          </DialogDescription>
        </DialogHeader>
        <div className="min-w-0 space-y-2 wrap-anywhere">
          <h3 className="font-medium">{review.title}</h3>
          <dl className="max-h-[42dvh] space-y-3 overflow-auto rounded-lg bg-muted p-3 text-xs">
            {fields.map(([key, label]) => <div key={key}>
              <dt className="font-medium">{label}</dt>
              <dd className="whitespace-pre-wrap text-muted-foreground">{review[key] || "—"}</dd>
            </div>)}
            {latest && <div>
              <dt className="font-medium">Latest reply excerpt</dt>
              <dd className="whitespace-pre-wrap text-muted-foreground">{latest}</dd>
            </div>}
          </dl>
          {(changed || pending) && <p role="alert" className="text-xs text-destructive">
            The task changed. Close this dialog and review it again after pending work finishes.
          </p>}
        </div>
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={() => setReview(undefined)}>Cancel</Button>
          <Button disabled={busy || pending || changed} onClick={async () => {
            if (review.native && await save({ action: "resetNative", controlRevision: review.control?.revision, thread: review.thread, taskId: review.id,
              revision: review.native.revision })) {
              setReview(undefined);
              toast.success("Your next run will start a fresh thread.");
            }
          }}>Use checkpoint</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>}
  </div>;
}

export function TaskBar({ data, task, choose, jump, busy, save }: Controls & Navigation & {
  task: Task; choose: (id: string) => void;
}) {
  // Keep the revision that the operator started editing, even as snapshots refresh.
  const [editing, edit] = useState<Task>();
  const latest = data.turns.find(t => t.id === task.latestTurnId);
  const excerpt = latest && latest.answer.slice(0, 1500);
  const general = task.id === data.tasks[0].id;
  const group = data.rooms.some(r => r.id === task.thread);

  async function copyCheckpoint(value: Task) {
    const text = [
      value.title, "Task ID " + value.id,
      ...fields.map(([key, label]) => label + "\n" + (value[key].trim() || "—")),
      latest && "Latest reply excerpt · " + latest.id + "\n" + excerpt,
    ].filter(Boolean).join("\n\n");
    try { await navigator.clipboard.writeText(text); toast.success("Checkpoint copied", { position: "top-center", duration: 1800 }); }
    catch { toast.error("Clipboard unavailable. Select the checkpoint text to copy it."); }
  }

  return <div className="flex min-w-0 shrink-0 items-center gap-1 border-b px-3 py-2 sm:px-5">
    <Select value={task.id} onValueChange={choose} disabled={busy}>
      <SelectTrigger size="sm" className="min-w-0 flex-1 *:data-[slot=select-value]:min-w-0 sm:max-w-80" aria-label="Task" title={task.title}>
        <SelectValue><span className="truncate">{task.title}</span></SelectValue>
      </SelectTrigger>
      <SelectContent position="popper" align="start" className="max-w-[min(90vw,24rem)]">
        {data.tasks.map(t => <SelectItem value={t.id} key={t.id}>
          <span className="wrap-anywhere">{t.title}</span>
        </SelectItem>)}
      </SelectContent>
    </Select>
    <Button variant="ghost" size="sm" disabled={busy} onClick={() => edit({
      id: "", thread: task.thread, revision: 0, title: "", objective: "", progress: "",
      evidence: "", decisions: "", nextActions: "", latestTurnId: null, worktree: null, native: null, reasoning: "auto",
    })}><Plus />New task</Button>
    <Button variant="ghost" size="sm" disabled={busy} onClick={() => edit(task)}><Flag />Checkpoint</Button>
    {editing && <Dialog open onOpenChange={open => { if (!busy && !open) edit(undefined); }}>
      <DialogContent className="max-h-[94dvh] overflow-y-auto sm:max-w-lg">
        <form className="grid min-w-0 gap-4" onSubmit={async e => {
          e.preventDefault();
          const { id, thread, title, objective, revision, progress, evidence, decisions, nextActions } = editing;
          if (await save(id ? { action: "checkpoint", id, thread, title, objective, revision, progress, evidence, decisions, nextActions }
            : { action: "newTask", thread, generalId: data.tasks[0].id, title, objective })) {
            edit(undefined);
            if (id) toast.success("Checkpoint saved", { position: "top-center", duration: 1800 });
          }
        }}>
          <DialogHeader>
            <DialogTitle>{editing.id ? "Task checkpoint" : "New task"}</DialogTitle>
            <DialogDescription>
              {editing.id ? "Carry these details into future turns, even when you change models."
                : "Choose a unique name in this project. The first completed turn sets the objective if you leave it blank."}
              {group && " All group members share this task."}
              {editing.id && !group && data.agents.some(a => a.id === task.thread && a.runner === "native") &&
                " Native Codex can update progress, evidence, pending decisions and next actions after a successful turn. Edits you save during a run take priority."}
            </DialogDescription>
          </DialogHeader>
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor="task-title">Task name</Label>
            <Input id="task-title" required maxLength={80} value={editing.title} readOnly={!!editing.id && general}
              onChange={e => edit({ ...editing, title: e.target.value })} />
            {editing.id && <span className="font-mono text-xs text-muted-foreground wrap-anywhere">{editing.id}</span>}
          </div>
          {editing.id && latest && <section className="min-w-0 rounded-lg bg-muted p-3 text-xs">
            <div className="mb-1 flex items-center justify-between gap-2">
              <h3 className="font-medium">Latest completed reply</h3>
              <Button type="button" size="xs" variant="outline" onClick={() => { edit(undefined); jump(latest); }}>View source</Button>
            </div>
            <p className="max-h-24 overflow-y-auto whitespace-pre-wrap wrap-anywhere">{excerpt}</p>
          </section>}
          {fields.map(([key, title]) => (editing.id || key === "objective") && <div key={key} className="grid min-w-0 gap-1.5">
            <Label htmlFor={"task-" + key}>{title}</Label>
            <Textarea id={"task-" + key} className="max-h-48" value={editing[key]} maxLength={2000}
              onChange={e => edit({ ...editing, [key]: e.target.value })} />
          </div>)}
          <DialogFooter>
            {editing.id && <Button type="button" variant="outline" onClick={() => copyCheckpoint(editing)}>
              <Copy />Copy checkpoint
            </Button>}
            <Button disabled={busy || !editing.title.trim()}>{editing.id ? "Save checkpoint" : "Create task"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>}
  </div>;
}

export function Remember({ turn, busy, save }: Controls & { turn: Turn }) {
  const [text, setText] = useState<string>();
  return <>
    <Button variant="ghost" size="xs" disabled={busy} onClick={() => setText(turn.answer.slice(0, 500))}>
      <BookPlus />Remember
    </Button>
    {text !== undefined && <Dialog open onOpenChange={open => { if (!open && !busy) setText(undefined); }}>
      <DialogContent className="max-h-[94dvh] overflow-y-auto sm:max-w-md">
        <form className="grid min-w-0 gap-4" onSubmit={async e => {
          e.preventDefault();
          if (await save({ action: "remember", thread: turn.thread, sourceTurnId: turn.id, text })) {
            setText(undefined);
            toast.success("Project fact saved in Memory", { position: "top-center", duration: 1800 });
          }
        }}>
          <DialogHeader>
            <DialogTitle>Remember a project fact</DialogTitle>
            <DialogDescription>
              Edit the excerpt before saving. Only this agent’s direct chats in this project and any routines here use it.
            </DialogDescription>
          </DialogHeader>
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor="project-fact">Fact</Label>
            <Textarea id="project-fact" className="min-h-32 max-h-60" required maxLength={500} value={text}
              onChange={e => setText(e.target.value)} />
            <p className="text-right text-xs text-muted-foreground">{text.length}/500</p>
          </div>
          <DialogFooter><Button disabled={busy || !text.trim()}>Save fact</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>}
  </>;
}

export function ProjectFacts({ data, jump, save, busy }: Controls & Navigation) {
  const [editing, edit] = useState<Fact>();
  const [deleting, confirm] = useState<Fact>();
  return <section className="mt-5 min-w-0 space-y-2 border-t pt-4">
    <h3 className="font-medium">Project facts · {data.facts.length}/16</h3>
    <p className="font-mono text-xs text-muted-foreground wrap-anywhere">{data.project}</p>
    <p className="text-xs leading-relaxed text-muted-foreground">
      Choose Remember under a reply to save a fact for this agent’s direct chats in this project and any routines here.
      Changes leave the original messages intact.
    </p>
    {data.facts.map(fact => {
      const source = data.turns.find(t => t.id === fact.sourceTurnId);
      const task = data.tasks.find(t => t.id === source?.taskId);
      return <article key={fact.id} className="min-w-0 space-y-2 rounded-lg border p-3">
        {editing?.id === fact.id
          ? <Textarea aria-label="Edit fact" className="max-h-48" maxLength={500} value={editing.text}
              onChange={e => edit({ ...editing, text: e.target.value })} />
          : <p className="whitespace-pre-wrap wrap-anywhere">{fact.text}</p>}
        <div className="flex flex-wrap items-center gap-1">
          {editing?.id === fact.id ? <>
            <Button type="button" size="xs" disabled={busy || !editing.text.trim()} onClick={async () => {
              const { id, thread, revision, text } = editing;
              if (await save({ action: "editFact", id, thread, revision, text })) edit(undefined);
            }}>Save fact</Button>
            <Button type="button" size="xs" variant="ghost" onClick={() => edit(undefined)}>Cancel</Button>
          </> : deleting?.id === fact.id ? <>
            <Button type="button" size="xs" variant="destructive" disabled={busy} onClick={async () => {
              const { id, thread, revision } = deleting;
              if (await save({ action: "forget", id, thread, revision })) confirm(undefined);
            }}>Confirm delete</Button>
            <Button type="button" variant="ghost" size="xs" onClick={() => confirm(undefined)}>Cancel</Button>
          </> : <>
            {source && task && <Button type="button" variant="link" size="xs" className="mr-auto max-w-full px-0"
              onClick={() => jump(source)}><span className="truncate">View source · {task.title}</span></Button>}
            <Button type="button" variant="outline" size="xs" disabled={busy || !!editing || !!deleting} onClick={() => edit(fact)}>Edit</Button>
            <Button type="button" variant="ghost" size="xs" disabled={busy || !!editing || !!deleting} onClick={() => confirm(fact)}>Delete</Button>
          </>}
        </div>
      </article>;
    })}
  </section>;
}
