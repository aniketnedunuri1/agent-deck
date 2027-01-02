import { ShieldCheck, ShieldQuestion } from "lucide-react";
import { canSend } from "./resident-sessions";
import * as React from "react";
import type { Action, CommandApproval, Permissions, Personal, Resident, Save, Task, WorkspaceStep, WriteApproval } from "@/lib/residents";
import { Button } from "./ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "./ui/dialog";
import { Label } from "./ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";

export const restricted: Permissions = { config: "isolated", files: "read", mcp: "restricted", servers: [] };

export function permissionLabel(value: Permissions) {
  return [
    value.config === "personal" ? "Personal" : "Isolated",
    value.mac ? "Mac access" : value.files === "write" ? "Workspace write" : "Read only",
    value.mcp === "inherit" ? "MCP · " + value.servers.map(s => s.split("@")[0]).join(", ") : "MCP restricted",
  ].join(" · ");
}

export function PermissionFields({ defaultEdits, shared, personal, value, change }: {
  defaultEdits?: boolean; shared?: boolean;
  personal: Personal | null; value: Permissions; change: (permissions: Permissions) => void;
}) {
  const servers = [...new Set([...(personal?.servers ?? []), ...value.servers])];
  return <fieldset className="grid min-w-0 gap-4 rounded-xl border bg-muted/40 p-4">
    <legend className="px-1 font-medium">Tools &amp; Permissions</legend>
    <p className="text-xs leading-relaxed text-muted-foreground">{shared && defaultEdits ? "Direct chats allow project edits by default. Groups, helpers and routines stay read only."
      : shared ? "Read only by default. Choose Allow edits in a direct chat to approve a single write."
      : personal
      ? "For direct chats only. Groups, helpers and routines run isolated with read-only files and restricted MCP."
      : "This host supports only isolated, read-only Codex runs with restricted MCP."}</p>
    <div className="grid min-w-0 gap-1.5 sm:grid-cols-2 sm:items-center sm:gap-3">
      <Label htmlFor="codex-config">Codex configuration</Label>
      <Select disabled={!personal} value={value.config} onValueChange={config => change({ ...value, config: config as Permissions["config"] })}>
        <SelectTrigger id="codex-config" className="w-full"><SelectValue /></SelectTrigger>
        <SelectContent position="popper">
          <SelectItem value="personal">Personal</SelectItem>
          <SelectItem value="isolated">Isolated</SelectItem>
        </SelectContent>
      </Select>
      <Label htmlFor="codex-files">File permissions</Label>
      <Select disabled={!personal} value={shared && defaultEdits ? "write" : value.files} onValueChange={files => change({ ...value, files: files as Permissions["files"] })}>
        <SelectTrigger id="codex-files" className="w-full"><SelectValue /></SelectTrigger>
        <SelectContent position="popper">
          <SelectItem value="read">Read only</SelectItem>
          <SelectItem value="write">Workspace write</SelectItem>
        </SelectContent>
      </Select>
      <Label htmlFor="codex-mcp">MCP tools</Label>
      <Select disabled={!personal} value={value.mcp} onValueChange={mcp => change({ ...value, mcp: mcp as Permissions["mcp"], servers: [] })}>
        <SelectTrigger id="codex-mcp" className="w-full"><SelectValue /></SelectTrigger>
        <SelectContent position="popper">
          <SelectItem value="restricted">Restricted</SelectItem>
          <SelectItem value="inherit" disabled={!servers.length}>Inherit personal MCP</SelectItem>
        </SelectContent>
      </Select>
    </div>
    {personal && <div className="space-y-1 text-xs leading-relaxed text-muted-foreground wrap-anywhere">
      {personal.mac && value.files === "write" && value.config === "personal" && value.mcp === "restricted" &&
        <p>Native tasks offer Mac access. Review it per message, or uncheck it before the first message for project isolation.</p>}
      <p>Both modes keep your CLI login. Personal uses your model and effort when Agent Deck leaves them unset. Personal native chats can use your skills. Type $ or / to find one. Skill instructions never grant access to new tools or folders. Hooks and plugin runtimes stay off.</p>
      {value.files === "write" && <p>Approve edits and tests in an isolated Git worktree per run. Native sessions can remember your approval for each repository.</p>}
      {!personal.servers.length && <p>No eligible local MCP servers. Only approved loopback read_status actions are supported.</p>}
    </div>}
    {value.mcp === "inherit" && <div className="grid min-w-0 gap-2 text-xs">
      <p>Allow one read per selected server on each direct run. Results go to Codex. All other actions stay blocked.</p>
      {servers.map(server => {
        const selected = value.servers.includes(server);
        const stale = !personal?.servers.includes(server);
        return <label key={server} className="flex min-w-0 items-center gap-2 rounded-md border p-2">
          <input type="checkbox" className="size-4 shrink-0 accent-primary" checked={selected} disabled={stale && !selected}
            onChange={() => change({ ...value, servers: selected ? value.servers.filter(s => s !== server) : [...value.servers, server] })} />
          <span className="font-mono wrap-anywhere">{server}{stale && " (unavailable)"}</span>
        </label>;
      })}
      {value.servers.some(server => !personal?.servers.includes(server)) &&
        <p role="alert" className="text-destructive">Remove unavailable actions before saving.</p>}
      {!value.servers.length && <p role="alert" className="text-destructive">Choose a server or switch MCP tools to Restricted.</p>}
    </div>}
  </fieldset>;
}

export type Review = {
  operation: Extract<Action, { action: "retry" | "send" }> & { writeApproval: WriteApproval };
  task: Task; route: string; desktopId?: string;
};

export function WriteReview({ localHost, sharedName, review, busy, cancel, approve, trustAgent }: {
  localHost?: boolean; sharedName?: string; review: Review; busy: boolean; cancel: () => void; approve: (remember?: boolean, extras?: Pick<Permissions, "desktop" | "direct">) => void; trustAgent?: string;
}) {
  const { task, route, operation } = review;
  const approval = operation.writeApproval;
  const fixed = operation.action === "retry" || !!task.native;
  const [tools, setTools] = React.useState(!!(operation.permissions.desktop || task.native?.desktop));
  const [direct, setDirect] = React.useState(!!(operation.permissions.direct || task.native?.direct));
  if (sharedName) return <Dialog open onOpenChange={open => { if (!open && !busy) cancel(); }}>
    <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-md">
      <DialogHeader>
        <DialogTitle>Allow edits in {sharedName}?</DialogTitle>
        <DialogDescription>{localHost ? "For this message, Codex can change or delete files and run tests in the approved Mac folder. Files stay on the Mac." : "For this message, Codex can change or delete shared files and run tests. Both devices will see the changes."}</DialogDescription>
      </DialogHeader>
      <p className="max-h-[35dvh] overflow-auto rounded-lg bg-muted p-3 text-sm whitespace-pre-wrap wrap-anywhere">{approval.prompt}</p>
      {operation.action === "send" && !!operation.images?.length && <p className="text-sm">Attached images · {operation.images.length}</p>}
      <DialogFooter>
        <Button variant="ghost" disabled={busy} onClick={cancel}>Cancel</Button>
        <Button disabled={busy} onClick={() => approve()}>Approve and run</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
  if (approval.mac) return <Dialog open onOpenChange={open => { if (!open && !busy) cancel(); }}>
    <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-md">
      <DialogHeader>
        <DialogTitle>Use Mac access for this message?</DialogTitle>
        <DialogDescription>
          Your personal Codex profile allows edits outside this project, including Documents, app data and Codex settings.
          Commands can use your allowed network destinations. Codex automatically reviews requests for extra access.
        </DialogDescription>
      </DialogHeader>
      <p className="text-sm wrap-anywhere">{task.title} · {approval.cwd}</p>
      <p className="max-h-[25dvh] overflow-auto rounded-lg bg-muted px-3 py-2 text-sm whitespace-pre-wrap wrap-anywhere">{approval.prompt}</p>
      {review.desktopId && <div>
        <label className="flex min-h-9 items-center gap-2 text-sm font-medium">
          <input type="checkbox" disabled={busy || fixed} checked={tools} onChange={e => setTools(e.target.checked)} />
          Desktop tools
        </label>
        <p className="mt-1 text-xs text-muted-foreground">Plugins can see and control your screen, browser and connected apps. This chat may appear in Codex history.</p>
      </div>}
      <div>
        <label className="flex min-h-9 items-center gap-2 text-sm font-medium">
          <input type="checkbox" disabled={busy || fixed || !!task.worktree} checked={direct} onChange={e => setDirect(e.target.checked)} />
          Edit project directly
        </label>
        <p className="mt-1 text-xs text-muted-foreground">{direct
          ? "Edits affect your files immediately, including uncommitted work. No automatic Docker checks."
          : "Git edits use a separate worktree. Other folders are edited in place."}</p>
      </div>
      {fixed && <p className="text-xs">Start a new task to change access.</p>}
      <DialogFooter>
        <Button variant="ghost" disabled={busy} onClick={cancel}>Cancel</Button>
        <Button disabled={busy || (tools && !review.desktopId)} onClick={() => approve(false, {
          ...(tools && { desktop: review.desktopId }), ...(direct && { direct: true }),
        })}>Allow once</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
  return <Dialog open onOpenChange={open => { if (!open && !busy) cancel(); }}>
    <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>Review workspace write</DialogTitle>
        <DialogDescription>Codex can edit or delete files and run tests in the isolated task worktree. Applying changes to your checkout and running commands outside the sandbox require separate approval.</DialogDescription>
      </DialogHeader>
      <div className="min-w-0 space-y-2 wrap-anywhere">
        <p className="font-medium">{task.title}</p>
        <p>Repository <code className="text-xs">{approval.cwd}</code></p>
        {task.worktree ? <p>Continue in <code className="text-xs">{task.worktree.path}</code></p>
          : <p>Start from the approved checkout’s current commit. Uncommitted changes stay in your checkout.</p>}
        <p className="text-sm text-muted-foreground">
          {task.worktree && <>A clean worktree can advance from <code>{task.worktree.base.slice(0, 8)}</code> to the latest local commit on the same branch. Local edits stay in place. </>}
          Node projects use an installed runtime and prepare npm dependencies offline when available.
        </p>
        {trustAgent && <p className="text-sm">Trusting this project lets {trustAgent} edit and test across direct tasks in this repository. Folder only blocks requests to run outside the sandbox. Revoke access from the message box.</p>}
        <p className="text-xs text-muted-foreground">{route}</p>
        <p className="max-h-[28dvh] overflow-y-auto rounded-md bg-muted p-3 whitespace-pre-wrap">{approval.prompt}</p>
      </div>
      <DialogFooter>
        <Button variant="ghost" disabled={busy} onClick={cancel}>Cancel</Button>
        {trustAgent && <Button variant="outline" disabled={busy} onClick={() => approve(true)}>Trust this project</Button>}
        <Button disabled={busy} onClick={() => approve()}>{operation.action === "retry" ? "Approve retry" : "Approve and run"}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

const labels: Record<WorkspaceStep,string> = {
  sync: "Fetch and fast-forward", apply: "Apply to checkout", prepare: "Commit tested changes",
  push: "Push new branch", pull: "Open pull request", merge: "Merge pull request", close: "Close workspace",
};

function WorkspaceActions({ task, project, save, busy }: { task: Task; project: string; save: Save; busy: boolean }) {
  const tree = task.worktree!;
  const { delivery, review: pending } = tree;
  const [requested, request] = React.useState<string>();
  const review = pending?.review;
  const steps: WorkspaceStep[] = tree.cleaning ? [] : !delivery ? ["sync", "apply", "prepare"]
    : delivery.merged ? [] : delivery.number ? ["merge"] : delivery.pushed ? ["pull"] : ["push"];
  const submit = (step: WorkspaceStep, request: string, decision?: string, cancel = false) => save({ action: cancel ? "cancelWorkspaceReview" : "workspace", step, request,
    decision, project, thread: task.thread, taskId: task.id, controlRevision: task.control?.revision });
  return <div className="space-y-2 text-sm wrap-anywhere">
    <p className="font-mono text-xs">{tree.taskBranch}</p>
    {delivery && <p>{delivery.repo} · {delivery.title} {delivery.number && " · PR #" + delivery.number}
      {delivery.merged ? " · Merged" : delivery.pushed ? " · Pushed" : " · Local commit"}</p>}
    <div className="flex flex-wrap gap-2">
      {[...steps, "close" as const].map(step => <Button key={step} variant="outline" size="xs" disabled={busy || !canSend(task)}
        onClick={async () => { const id = crypto.randomUUID(); request(undefined); if (await submit(step, id)) request(id); }}>Review · {labels[step]}</Button>)}
    </div>
    {requested && pending && review?.request === requested && review.project === project &&
      review.control === task.control?.revision && <div className="space-y-2 rounded-md border p-3">
      <strong>{labels[review.step]}</strong>
      <p>{review.repo || project} · {review.branch} · {review.base}</p>
      {delivery && review.step !== "close" && <p>Tested against {review.target} at {delivery.parent}</p>}
      {!!review.deleted?.length && <div className="text-destructive">
        <strong>This patch deletes {review.deleted.length} {review.deleted.length === 1 ? "file" : "files"}.</strong>
        <pre className="max-h-32 overflow-auto text-xs">{review.deleted.join("\n")}</pre>
      </div>}
      {review.step === "apply" ? <>
        <p>Warning · The patch can change or delete files. Writes the displayed patch directly to {review.sourceBranch} at {review.checkout}. Check for conflicts with existing edits.</p>
        <pre className="overflow-auto">{review.edits || "Clean checkout"}</pre>
      </> : review.step === "close" ? <p>Remove the clean task worktree and its local branch. History stays available.</p>
        : <p>Base · {review.target}. {review.step === "prepare" ? "Creates a local commit and freezes edits." :
          "Contacts GitHub."} {review.step === "merge" && `Merge PR #${delivery?.number} and clean up the local task branch if safe.`}</p>}
      {review.diff && <pre className="max-h-64 overflow-auto text-xs">{review.diff}</pre>}
      <Button size="sm" variant={review.deleted?.length || review.step === "close" || review.step === "merge" ? "destructive" : "default"}
        disabled={busy || !canSend(task)} onClick={() => {
        request(undefined);
        void submit(review.step, requested, pending.id);
      }}>Approve · {labels[review.step]}{review.deleted?.length ? " including deletions" : ""}</Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => {
        request(undefined);
        void submit(review.step, requested, pending.id, true);
      }}>Cancel</Button>
    </div>}
  </div>;
}

export function WorktreeDetails({ task, project, save, busy, close }: {
  task: Task; project?: string | null; save: Save; busy: boolean; close: () => void;
}) {
  const tree = task.worktree;
  if (!tree) return null;
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-3xl">
      <DialogHeader className="min-w-0 wrap-anywhere">
        <DialogTitle>Changes · {task.title}</DialogTitle>
        <DialogDescription>
          This task edits a separate copy of your project. Your checkout stays unchanged until you apply a patch.
          {!tree.taskBranch && " This older task has no managed branch. Start a new task to use Git delivery controls."}
        </DialogDescription>
      </DialogHeader>
      <details className="min-w-0 text-xs text-muted-foreground wrap-anywhere">
        <summary className="cursor-pointer">Worktree location and base commit</summary>
        <p className="mt-1 select-text font-mono">{tree.path}<br />{tree.base}</p>
      </details>
      <div className="min-w-0 space-y-2">
        {tree.taskBranch && project && <WorkspaceActions task={task} project={project} save={save} busy={busy} />}
        <h3 className="font-medium">Workspace and checks</h3>
        <pre className="max-h-[20dvh] overflow-auto rounded-md bg-muted p-3 text-xs whitespace-pre-wrap wrap-anywhere">{tree.checks || "No checks recorded."}</pre>
        <h3 className="font-medium">Changes from base</h3>
        <pre className="max-h-[45dvh] overflow-auto rounded-md bg-muted p-3 text-xs">{tree.diff || "No diff recorded."}</pre>
      </div>
    </DialogContent>
  </Dialog>;
}

type ProjectAccess = {
  agent: Resident; project: string; busy: boolean; save: Save;
};

export function ProjectTrust({ agent, project, folderOnly, writeGrant, busy, save }: ProjectAccess & { folderOnly: boolean; writeGrant: string }) {
  return <Dialog>
    <DialogTrigger asChild>
      <Button type="button" variant="ghost" size="xs" title="Manage automatic workspace writes">
        <ShieldCheck />{folderOnly ? "Folder only" : "Trusted"}
      </Button>
    </DialogTrigger>
    <DialogContent className="max-h-[92dvh] overflow-y-auto wrap-anywhere">
      <DialogHeader>
        <DialogTitle>Trusted project</DialogTitle>
        <DialogDescription>{agent.name} can edit, delete and test files in isolated worktrees across direct tasks in this repository. Keep separate copies of important uncommitted work.</DialogDescription>
      </DialogHeader>
      <code className="text-xs">{project}</code>
      {folderOnly ? <p>Codex commands use the task worktree and system tools. Network access and unsandboxed commands are disabled.</p>
        : <Button variant="outline" disabled={busy} onClick={() => save({
          action: "limitFolder", thread: agent.id, project, writeGrant,
        })}>Limit commands to this folder</Button>}
      <p>Revoking trust stops pending work using this approval. Existing edits stay on disk. Future runs will ask first.</p>
      <DialogFooter>
        <DialogClose asChild><Button variant="ghost" disabled={busy}>Cancel</Button></DialogClose>
        <Button disabled={busy} variant="destructive" onClick={() => save({
          action: "revokeWrite", thread: agent.id, project, writeGrant,
        })}>Revoke trust</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

// Keep the selected ID stable across polls. A new request must never take
// the place of a command the operator was about to approve.
export function CommandInbox({ agent, project, requests, tasks, busy, save, selected, select }: ProjectAccess & {
  requests: CommandApproval[]; tasks: Task[]; selected?: string; select: (id?: string) => void;
}) {
  const request = requests.find(r => r.id === selected);
  const task = tasks.find(t => t.id === request?.taskId);
  const decide = async (allow: boolean) => {
    if (!request || !task?.control || !canSend(task) || busy) return;
    if (await save({ action: "decideCommand", id: request.id, thread: agent.id, project,
      taskId: task.id, controlRevision: task.control.revision, allow })) select(undefined);
  };
  return <div className="flex shrink-0 items-center justify-between gap-2 border-b bg-muted/50 px-3 py-1.5 text-xs sm:px-5">
    <span role="status">{requests.some(r => r.tool) ? "Approval needed" : requests.length === 1 ? "Command needs approval" : requests.length + " commands need approval"}</span>
    <Button size="xs" variant="outline" onClick={() => select(requests[0].id)}><ShieldQuestion />{requests.some(r => r.tool) ? "Review requests" : "Review commands"}</Button>
    {request && task && <Dialog open onOpenChange={open => { if (!open && !busy) select(undefined); }}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto wrap-anywhere sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{request.tool ? "Allow this tool request?" : "Run outside the sandbox?"}</DialogTitle>
          <DialogDescription>{request.tool ? "Check the tool and its request. Only approve the action you intended." :
            "Only approve a command you trust. It and any scripts it runs may have full access to your Mac and network."}</DialogDescription>
        </DialogHeader>
        {requests.length > 1 && <Select value={request.id} onValueChange={select} disabled={busy}>
          <SelectTrigger aria-label="Pending commands" className="w-full min-w-0 *:data-[slot=select-value]:min-w-0"><SelectValue /></SelectTrigger>
          <SelectContent className="max-w-[86vw]">
            {requests.map(r => <SelectItem key={r.id} value={r.id}>
              <span className="truncate">{tasks.find(t => t.id === r.taskId)?.title}</span>
            </SelectItem>)}
          </SelectContent>
        </Select>}
        <div className="min-w-0 space-y-2">
          <p className="font-medium">{agent.name} · {task.title}</p>
          <p>Repository <code className="text-xs">{project}</code></p>
          <p>Working directory <code className="text-xs">{request.cwd}</code></p>
          <pre key={request.id} dir="ltr" className="max-h-[32dvh] overflow-y-auto rounded-lg bg-muted p-3 text-xs whitespace-pre-wrap wrap-anywhere">{request.command}</pre>
          <p className="text-xs text-muted-foreground">Expires at {new Date(request.expires).toLocaleTimeString()}</p>
          {!canSend(task) && <p role="status">Only the tab controlling this task can decide after handoff.</p>}
        </div>
        <DialogFooter>
          <Button disabled={busy || !canSend(task)} variant="outline" onClick={() => decide(false)}>Deny</Button>
          <Button disabled={busy || !canSend(task)} onClick={() => decide(true)}>Approve once</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>}
  </div>;
}
