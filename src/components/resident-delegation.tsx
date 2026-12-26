import { useRef, useState } from "react";
import { ArrowUpLeft, ExternalLink, GitFork, LoaderCircle, Server } from "lucide-react";
import { toast } from "sonner";
import type { Delegation, Resident, Save, Snapshot, Task } from "@/lib/residents";
import { WorktreeDetails } from "./resident-permissions";
import { previewRoutes, providers } from "./resident-routing";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "./ui/dialog";
import { Label } from "./ui/label";
import { Textarea } from "./ui/textarea";

export function HostPicker({ host }: { host: Snapshot["host"] }) {
  if (!host.links.length) return null;
  return <Dialog>
    <DialogTrigger asChild>
      <Button className="mx-3 mb-1 justify-start" variant="ghost"><Server />Choose host</Button>
    </DialogTrigger>
    <DialogContent className="max-h-[90dvh] overflow-y-auto">
      <DialogHeader>
        <DialogTitle>Choose host</DialogTitle>
        <DialogDescription className="wrap-anywhere">
          You’re on {host.name}. Open a separate installation in your browser. Agents, drafts and tasks stay on this host.
        </DialogDescription>
      </DialogHeader>
      <ul className="grid min-w-0 gap-1">
        {host.links.map(url => <li key={url} className="min-w-0">
          <a href={url} target="_blank" rel="noopener noreferrer"
            className="flex items-center justify-between gap-2 rounded-md border p-3 hover:bg-muted">
            <span className="wrap-anywhere">{url}</span><ExternalLink className="size-4 shrink-0" />
          </a>
        </li>)}
      </ul>
    </DialogContent>
  </Dialog>;
}

type Props = {
  data: Snapshot; task: Task; agent: Resident; save: Save; busy: boolean;
  visit: (thread: string, id: string) => void;
};

export function DelegationBar(props: Props) {
  const { data, task, visit, busy } = props;
  const [open, setOpen] = useState(false);
  const parent = data.delegations.find(d => d.childTaskId === task.id);
  const children = data.delegations.filter(d => d.parentTaskId === task.id);
  const active = children.filter(d => d.status === "queued" || d.status === "running");
  const name = (id: string) => data.agents.find(a => a.id === id)?.name;
  return <div className="flex min-w-0 shrink-0 items-center gap-1 border-b px-3 py-1 sm:px-5">
    {parent ? <Button variant="link" className="max-w-full px-0" size="xs" disabled={busy || !parent.available}
      onClick={() => visit(parent.parentThread, parent.parentTaskId)}>
      <ArrowUpLeft /><span className="truncate">{parent.available
        ? "Parent task · " + name(parent.parentThread) : "Parent task in another workspace"}</span>
    </Button> : <>
      <Button disabled={busy} variant="ghost" size="xs" onClick={() => setOpen(true)}><GitFork />Delegate</Button>
      <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
        {children.slice().reverse().map(child => {
          const running = child.status === "running";
          const detail = running && child.activity.split("\n").at(-1);
          return <Button key={child.childTaskId} variant="outline" size="xs" disabled={busy || !child.available}
            title={child.available ? "Open helper task · " + child.turnId : "Helper in another workspace"}
            onClick={() => visit(child.childThread, child.childTaskId)}>
            {running && <LoaderCircle className="animate-spin" />}
            <span className="max-w-24 truncate">{name(child.childThread)}</span>
            <span className="max-w-48 truncate text-muted-foreground">{detail || child.status}</span>
          </Button>;
        })}
      </div>
      {open && <Dialog open onOpenChange={value => { if (!busy) setOpen(value); }}>
        <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg">
          <DelegateForm {...props} active={active} close={() => setOpen(false)} />
        </DialogContent>
      </Dialog>}
    </>}
    <WorktreeDetails task={task} project={data.project} save={props.save} busy={busy} />
  </div>;
}

function DelegateForm({ agent, task, data, busy, save, active, close }: Props & { active: Delegation[]; close: () => void }) {
  const [brief, setBrief] = useState("");
  // Keep the approved provider and model fixed even if a second tab changes a profile.
  const [helpers, setHelpers] = useState<Resident[]>([]);
  const attempt = useRef<{ payload: string; requestId: string } | null>(null);
  const candidates = data.agents.filter(a => a.id !== agent.id && a.folder === agent.folder);
  const slots = 3 - active.length;
  const pending = (id: string) => active.some(d => d.childThread === id);
  const stale = helpers.some(h => !candidates.some(a => a.id === h.id && a.provider === h.provider && a.model === h.model));
  const prompt = brief.trim();
  const preview = helpers.length ? previewRoutes(helpers, prompt, "auto", data.settings.cliOnly) : undefined;
  const warning = stale ? "A workspace or profile changed. Clear your selection and review the agents again."
    : helpers.length > slots || helpers.some(h => pending(h.id)) ? "A helper is already active. Review your selection."
    : preview?.local ? "Use Task status in the conversation for a local lookup." : preview?.warning;
  const disabled = busy || !prompt || !helpers.length || !!warning;
  return <form className="grid min-w-0 gap-4" onSubmit={async e => {
    e.preventDefault();
    if (disabled) return;
    const expectedRoutes = helpers.map(({ id, provider, model }) => ({ id, provider, model }));
    const payload = JSON.stringify({ prompt, expectedRoutes });
    if (attempt.current?.payload !== payload) attempt.current = { payload, requestId: crypto.randomUUID() };
    if (await save({ action: "delegate", controlRevision: task.control?.revision, taskId: task.id, thread: task.thread, prompt,
      expectedRoutes, requestId: attempt.current.requestId })) {
      toast.success("Helper tasks queued");
      close();
    }
  }}>
    <DialogHeader>
      <DialogTitle>Delegate to helpers</DialogTitle>
      <DialogDescription className="wrap-anywhere">
        Each helper gets a new read-only task in this workspace with only your brief from {task.title}.
        Helpers use their own memory. Review each reply before sharing it back.
      </DialogDescription>
    </DialogHeader>
    <div className="grid min-w-0 gap-2">
      <Label htmlFor="helper-brief">Brief for all selected helpers</Label>
      <Textarea id="helper-brief" value={brief} required maxLength={16000} readOnly={busy} className="max-h-48 min-h-20"
        onChange={e => setBrief(e.target.value)} placeholder="Which tests cover the proposed change?" />
    </div>
    <fieldset className="min-w-0 space-y-1">
      <legend className="mb-1 font-medium">Helpers · {active.length} of 3 active</legend>
      {!candidates.length && <p className="text-muted-foreground">Create another agent with the same workspace folder to delegate.</p>}
      <div className="max-h-[25dvh] space-y-1 overflow-y-auto">
        {candidates.map(a => {
          const checked = helpers.some(h => h.id === a.id);
          const blocked = a.provider === "compatible" && data.settings.cliOnly;
          const note = blocked ? "CLI only" : pending(a.id) ? "Already active" : a.paused ? "Paused" : "";
          return <label key={a.id} className="flex items-center gap-2 rounded-md border p-2 has-[:disabled]:opacity-60">
            <input type="checkbox" className="size-4 shrink-0 accent-primary" checked={checked}
              disabled={busy || (!checked && (helpers.length >= slots || blocked || pending(a.id)))}
              onChange={() => setHelpers(checked ? helpers.filter(h => h.id !== a.id) : [...helpers, a])} />
            <span className="min-w-0 wrap-anywhere">{a.name}
              <span className="block text-xs text-muted-foreground">{[providers[a.provider], a.model || "CLI default", note].filter(Boolean).join(" · ")}</span>
            </span>
          </label>;
        })}
      </div>
      {stale && <Button type="button" size="xs" variant="outline" onClick={() => setHelpers([])}>Clear selection</Button>}
    </fieldset>
    {preview && <div className="space-y-1 text-xs text-muted-foreground wrap-anywhere">
      {preview.labels.map((label, i) => <p key={helpers[i].id}>{label}</p>)}
      <p>Each helper uses one run and provider quota.{helpers.some(h => h.provider === "compatible") &&
        " Compatible API calls may be billed separately."}</p>
      {warning && <p role="alert" className="text-destructive">{warning}</p>}
    </div>}
    <DialogFooter>
      <Button type="button" variant="ghost" disabled={busy} onClick={close}>Cancel</Button>
      <Button disabled={disabled}>{helpers.length ? "Approve " + helpers.length + (helpers.length === 1 ? " run" : " runs") : "Select helpers"}</Button>
    </DialogFooter>
  </form>;
}
