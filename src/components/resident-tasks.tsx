import { useState } from "react";
import { BookPlus, ChevronDown, Copy, Ellipsis, Flag, GitBranch, GitFork, Hand, Plus, RefreshCcw } from "lucide-react";
import { toast } from "sonner";
import type { Fact, Save, Snapshot, Task, Turn } from "@/lib/residents";
import { canSend } from "./resident-sessions";
import { WorktreeDetails } from "./resident-permissions";
import { DelegateForm } from "./resident-delegation";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./ui/dropdown-menu";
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

type NativeProps = Controls & { task: Task; data: Snapshot; pending: boolean };

export function NativeSession(props: NativeProps) {
  const [review, setReview] = useState<Task>();
  if (props.task.native?.state !== "blocked") return null;
  return <div className="mb-2 flex min-w-0 items-center justify-between gap-2 rounded-lg bg-muted px-2 py-1 text-xs">
    <p role="status">This thread is unavailable. Review the checkpoint to continue.</p>
    <Button size="xs" disabled={props.pending || props.busy}
      onClick={() => setReview(props.task)}><RefreshCcw />Fresh thread</Button>
    {review && <ThreadReview {...props} review={review} close={() => setReview(undefined)} />}
  </div>;
}

function ThreadReview({ task, data, pending, busy, save, review, close }: NativeProps & { review: Task; close: () => void }) {
  // A poll or another tab can advance the thread during confirmation.
  if (!task.native || !review.native) return null;
  const changed = review.native.revision !== task.native.revision ||
    review.revision !== task.revision || review.latestTurnId !== task.latestTurnId;
  const latest = data.turns.find(t => t.id === review.latestTurnId)?.answer.slice(0, 1500);
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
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
        <Button variant="ghost" onClick={close}>Cancel</Button>
        <Button disabled={busy || pending || changed} onClick={async () => {
          if (review.native && await save({ action: "resetNative", controlRevision: review.control?.revision, thread: review.thread, taskId: review.id,
            revision: review.native.revision })) {
            close();
            toast.success("Your next run will start a fresh thread.");
          }
        }}>Use checkpoint</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

function TaskTools({ data, task, busy, save, draftPlan }: Controls & { data: Snapshot; task: Task; draftPlan?: () => void }) {
  const [tool, show] = useState<"changes" | "delegate" | Task>();
  const agent = data.agents.find(a => a.id === task.thread);
  if (!agent) return null;
  const pending = data.turns.some(t => t.taskId === task.id && (t.status === "running" || t.status === "queued"));
  const allowDelegate = data.project === agent.folder && !data.delegations.some(d => d.childTaskId === task.id)
    && data.agents.some(a => !a.chat && a.id !== agent.id && a.folder === agent.folder);
  const intervene = data.project && task.control?.state === "agent";
  const fresh = agent.runner === "native" && !!task.native;
  if (!draftPlan && !allowDelegate && !task.worktree && !fresh && !intervene && !tool) return null;
  const locked = busy || !canSend(task);
  const close = () => show(undefined);
  return <>
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="icon-sm" variant="ghost" aria-label="Task tools" title="Task tools"><Ellipsis /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        {task.worktree && <DropdownMenuItem onSelect={() => show("changes")}><GitBranch />Changes</DropdownMenuItem>}
        {draftPlan && <DropdownMenuItem disabled={locked} onSelect={draftPlan}><GitFork />Draft team plan</DropdownMenuItem>}
        {allowDelegate && <DropdownMenuItem disabled={locked} onSelect={() => show("delegate")}><GitFork />Delegate to helpers</DropdownMenuItem>}
        {intervene && <DropdownMenuItem disabled={busy} onSelect={() => {
          if (!task.control || !data.project) return;
          if (data.approvals?.some(r => r.taskId === task.id) && !window.confirm("Taking control denies the pending command. Take control anyway?")) return;
          void save({ action: "intervene", thread: task.thread, taskId: task.id, project: data.project, controlRevision: task.control.revision });
        }}><Hand />Take control</DropdownMenuItem>}
        {fresh && <DropdownMenuItem disabled={pending || locked} onSelect={() => show(task)}><RefreshCcw />Fresh thread</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
    {tool === "changes" && <WorktreeDetails task={task} project={data.project} busy={locked} save={save} close={close} />}
    {tool === "delegate" && allowDelegate && <Dialog open onOpenChange={value => { if (!busy && !value) close(); }}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg">
        <DelegateForm task={task} data={data} agent={agent} save={save} busy={locked} close={close} />
      </DialogContent>
    </Dialog>}
    {typeof tool === "object" && <ThreadReview task={task} data={data} busy={locked} pending={pending} save={save} review={tool} close={close} />}
  </>;
}

export function TaskBar({ data, task, choose, jump, busy, save, history, draftPlan, visit }: Controls & Navigation & {
  draftPlan?: () => void;
  visit: (thread: string, id: string, project?: string, turnId?: string) => void;
  task: Task; choose: (id: string) => void; history?: () => void;
}) {
  // Keep the revision that the operator started editing, even as snapshots refresh.
  const [editing, edit] = useState<Task>();
  const latest = data.turns.find(t => t.id === task.latestTurnId);
  const excerpt = latest && latest.answer.slice(0, 1500);
  const general = task.id === data.tasks[0].id;
  const group = data.rooms.some(r => r.id === task.thread);

  const states = new Map<string, string>();
  for (const turn of data.turns) {
    if (turn.local) continue;
    const prior = states.get(turn.taskId);
    if (prior === "running" || (prior === "queued" && turn.status !== "running")) continue;
    states.set(turn.taskId, turn.status);
  }
  for (const approval of data.approvals ?? []) states.set(approval.taskId, "needs approval");

  async function copyCheckpoint(value: Task) {
    const text = [
      value.title, "Task ID " + value.id,
      ...fields.map(([key, label]) => label + "\n" + (value[key].trim() || "—")),
      latest && "Latest reply excerpt · " + latest.id + "\n" + excerpt,
    ].filter(Boolean).join("\n\n");
    try { await navigator.clipboard.writeText(text); toast.success("Checkpoint copied", { position: "top-center", duration: 1800 }); }
    catch { toast.error("Clipboard unavailable. Select the checkpoint text to copy it."); }
  }

  return <div className="flex min-w-0 flex-[2_1_19rem] items-center gap-1">
    {history ? <Button variant="outline" size="sm" className="min-w-0 flex-1 justify-between font-normal sm:max-w-80"
      aria-label="Task" aria-haspopup="dialog" title={task.title + " · View history"} disabled={busy} onClick={history}>
      <span className="truncate">{task.title}</span>
      {!!task.archived && <span className="text-xs text-muted-foreground">Archived</span>}
      <ChevronDown className="text-muted-foreground" />
    </Button> : <Select value={task.id} onValueChange={choose} disabled={busy}>
      <SelectTrigger size="sm" className="min-w-0 flex-1 *:data-[slot=select-value]:min-w-0 sm:max-w-80" aria-label="Task" title={task.title}>
        <SelectValue><span className="truncate">{task.title}</span></SelectValue>
      </SelectTrigger>
      <SelectContent position="popper" align="start" className="max-w-[min(90vw,24rem)]">
        {data.tasks.map(t => <SelectItem value={t.id} key={t.id} textValue={t.title}>
          <span className="min-w-0 wrap-anywhere">{t.title}</span>
          <span className="ml-auto shrink-0 text-xs text-muted-foreground capitalize">{states.get(t.id) ?? "idle"}</span>
        </SelectItem>)}
      </SelectContent>
    </Select>}
    <Button variant="ghost" size="sm" disabled={busy} onClick={() => edit({
      id: "", thread: task.thread, revision: 0, title: "", objective: "", progress: "",
      evidence: "", decisions: "", nextActions: "", latestTurnId: null, worktree: null, native: null, reasoning: "auto",
    })}><Plus />New task</Button>
    <Button variant="ghost" size="sm" aria-label="Checkpoint" title="Checkpoint" disabled={busy} onClick={() => edit(task)}><Flag /><span className="hidden @4xl/chat:inline">Checkpoint</span></Button>
    <TaskTools draftPlan={draftPlan} key={task.id} task={task} data={data} busy={busy} save={save} />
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
                : "This task gets its own chat and checkpoint in this project. Leave the objective blank to use your first completed request."}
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
          {editing.plan?.state === "saved" && <div className="flex min-w-0 flex-wrap gap-1">
            {editing.plan.steps.filter(step => step.status === "completed").map(step =>
              <Button key={step.turnId} type="button" size="sm" variant="outline" disabled={!step.available}
                onClick={() => step.taskId && visit(step.route.id, step.taskId, data.project ?? undefined, step.turnId)}>
                <span className="truncate">{step.helper} reply</span>
              </Button>)}
          </div>}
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
  const [summary, setSummary] = useState(false);
  const [text, setText] = useState<string>();
  return <>
    <Button variant="ghost" size="xs" disabled={busy} onClick={() => { setSummary(false); setText(turn.answer.slice(0, 500)); }}>
      <BookPlus />Remember
    </Button>
    {text !== undefined && <Dialog open onOpenChange={open => { if (!open && !busy) setText(undefined); }}>
      <DialogContent className="max-h-[94dvh] overflow-y-auto sm:max-w-md">
        <form className="grid min-w-0 gap-4" onSubmit={async e => {
          e.preventDefault();
          if (await save({ action: "remember", summary, thread: turn.thread, sourceTurnId: turn.id, text })) {
            setText(undefined);
            toast.success(summary ? "Summary saved privately. Choose Audience in Memory to share." : "Project fact saved in Memory", { position: "top-center", duration: 1800 });
          }
        }}>
          <DialogHeader>
            <DialogTitle>Remember a project fact</DialogTitle>
            <DialogDescription>
              {summary ? "Write only the result. Leave out paths, titles, tool output and private details. Save privately, then choose one agent in Memory." : "Edit the excerpt before saving. Only this agent’s direct chats in this project and any routines here use it."}
            </DialogDescription>
          </DialogHeader>
          <div className="grid min-w-0 gap-1.5">
            {turn.source === "user" && <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={summary} onChange={e => {
                setSummary(e.target.checked);
                setText(e.target.checked ? "" : turn.answer.slice(0, 500));
              }} />Write a completion summary
            </label>}
            <Label htmlFor="project-fact">{summary ? "Summary" : "Fact"}</Label>
            <Textarea id="project-fact" className="min-h-32 max-h-60" required maxLength={500} value={text}
              onChange={e => setText(e.target.value)} />
            <p className="text-right text-xs text-muted-foreground">{text.length}/500</p>
          </div>
          <DialogFooter><Button disabled={busy || !text.trim()}>{summary ? "Save summary" : "Save fact"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>}
  </>;
}

export function ProjectFacts({ data, jump, save, busy }: Controls & Navigation) {
  const [editing, edit] = useState<Fact>();
  const [deleting, confirm] = useState<Fact>();
  const [sharing, share] = useState<{ fact: Fact; audience: string }>();
  const thread = data.tasks[0]?.thread;
  const recipients = data.agents.filter(a => a.id !== thread && data.project && a.projects.includes(data.project));
  const label = (id?: string | null) => id === "agent" ? "This agent across all projects" :
    id === "personal" ? "All agents across all projects" :
    id ? (recipients.find(a => a.id === id)?.name ?? "Unavailable agent") + " in this project" : "Private to this agent and project";
  return <section className="mt-5 min-w-0 space-y-2 border-t pt-4">
    <h3 className="font-medium">Project facts · {data.facts.length}/128</h3>
    <p className="font-mono text-xs text-muted-foreground wrap-anywhere">{data.project}</p>
    <p className="text-xs leading-relaxed text-muted-foreground">
      Choose Remember under a reply to save a fact for this agent’s direct chats in this project and any routines here.
      Use /remember followed by a fact, /recall followed by search terms, or /tasks in direct chat.
      Each run receives up to 16 ranked facts. Editing stops sharing. Changes leave earlier messages and existing Native context intact.
    </p>
    {!!data.suggestions?.length && <h4 className="text-sm font-medium">Suggested from your messages</h4>}
    {data.suggestions?.map(({ sourceTurnId, text }) => {
      const source = data.turns.find(t => t.id === sourceTurnId);
      return <article key={sourceTurnId} className="space-y-2 rounded-lg border p-3">
        <p className="wrap-anywhere">{text}</p>
        <div className="flex flex-wrap gap-1">
          <Button type="button" size="xs" disabled={busy || data.facts.length >= 128}
            onClick={() => void save({ action: "acceptMemory", thread, sourceTurnId, text })}>Save privately</Button>
          <Button type="button" size="xs" variant="ghost" disabled={busy}
            onClick={() => void save({ action: "dismissMemory", thread, sourceTurnId })}>Dismiss</Button>
          {source && <Button type="button" size="xs" variant="link" onClick={() => jump(source)}>View source</Button>}
        </div>
      </article>;
    })}
    {!!data.inherited?.length && <h4 className="text-sm font-medium">Available from other conversations</h4>}
    {data.inherited?.map(f => <article key={f.id} className="rounded-lg border p-3">
      <p className="wrap-anywhere">{f.text}</p>
      <p className="text-xs text-muted-foreground">{f.summary ? "Completed work · " : ""}{f.audience === thread ? "Shared with this agent" : label(f.audience)} · {new Date(f.updated).toLocaleDateString()}</p>
    </article>)}
    {!!data.facts.length && <h4 className="text-sm font-medium">Saved here</h4>}
    {data.facts.map(fact => {
      const source = data.turns.find(t => t.id === fact.sourceTurnId);
      const task = data.tasks.find(t => t.id === source?.taskId);
      return <article key={fact.id} className="min-w-0 space-y-2 rounded-lg border p-3">
        <p className="text-xs text-muted-foreground">{fact.summary ? "Completed work · " : ""}{label(fact.audience)}{fact.createdAt && " · " + new Date(fact.createdAt).toLocaleDateString()}</p>
        {sharing?.fact.id === fact.id && <div className="grid gap-2">
          <Select value={sharing.audience} onValueChange={audience => share({ ...sharing, audience })}>
            <SelectTrigger aria-label="Memory audience" className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              {["private", ...(fact.summary ? [] : ["agent", "personal"]), ...recipients.map(a => a.id)].map(id =>
                <SelectItem key={id} value={id}>{label(id === "private" ? null : id)}</SelectItem>)}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">Only the saved text is shared. A named Forge recipient can also use it on assignments from this agent in this project.</p>
          <div className="flex gap-1">
            <Button type="button" size="xs" disabled={busy} onClick={async () => {
              if (await save({ action: "shareMemory", thread, id: fact.id, revision: sharing.fact.revision, audience: sharing.audience })) share(undefined);
            }}>Apply audience</Button>
            <Button type="button" size="xs" variant="ghost" onClick={() => share(undefined)}>Cancel</Button>
          </div>
        </div>}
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
            <Button type="button" variant="ghost" size="xs" disabled={busy || !!editing || !!deleting}
              onClick={() => share({ fact, audience: fact.audience ?? "private" })}>Audience</Button>
            <Button type="button" variant="outline" size="xs" disabled={busy || !!editing || !!deleting || !!sharing} onClick={() => edit(fact)}>Edit</Button>
            <Button type="button" variant="ghost" size="xs" disabled={busy || !!editing || !!deleting} onClick={() => confirm(fact)}>Delete</Button>
          </>}
        </div>
      </article>;
    })}
  </section>;
}
