import { GitBranch, ShieldCheck, ShieldQuestion } from "lucide-react";
import { canSend } from "./resident-sessions";
import type { Action, CommandApproval, Permissions, Personal, Resident, Save, Task, WriteApproval } from "@/lib/residents";
import { Button } from "./ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "./ui/dialog";
import { Label } from "./ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";

export const restricted: Permissions = { config: "isolated", files: "read", mcp: "restricted", servers: [] };

export function permissionLabel(value: Permissions) {
  return [
    value.config === "personal" ? "Personal" : "Isolated",
    value.files === "write" ? "Workspace write" : "Read only",
    value.mcp === "inherit" ? "MCP · " + value.servers.map(s => s.split("@")[0]).join(", ") : "MCP restricted",
  ].join(" · ");
}

export function PermissionFields({ personal, value, change }: {
  personal: Personal | null; value: Permissions; change: (permissions: Permissions) => void;
}) {
  const servers = [...new Set([...(personal?.servers ?? []), ...value.servers])];
  return <fieldset className="grid min-w-0 gap-3 rounded-lg border p-3">
    <legend className="px-1 font-medium">Tools &amp; Permissions</legend>
    <p className="text-xs leading-relaxed text-muted-foreground">{personal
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
      <Select disabled={!personal} value={value.files} onValueChange={files => change({ ...value, files: files as Permissions["files"] })}>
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
      <p>Both modes keep your CLI login. Personal uses your model and effort when Agent Deck leaves them unset. Hooks and plugins stay off.</p>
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
  task: Task; route: string;
};

export function WriteReview({ review, busy, cancel, approve, trustAgent }: {
  review: Review; busy: boolean; cancel: () => void; approve: (remember?: boolean) => void; trustAgent?: string;
}) {
  const { task, route, operation } = review;
  const approval = operation.writeApproval;
  return <Dialog open onOpenChange={open => { if (!open && !busy) cancel(); }}>
    <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>Review workspace write</DialogTitle>
        <DialogDescription>Codex can edit files and run tests in an isolated Git worktree. Commands outside the sandbox require separate approval.</DialogDescription>
      </DialogHeader>
      <div className="min-w-0 space-y-2 wrap-anywhere">
        <p className="font-medium">{task.title}</p>
        <p>Repository <code className="text-xs">{approval.cwd}</code></p>
        {task.worktree ? <p>Continue in <code className="text-xs">{task.worktree.path}</code></p>
          : <p>Start from the committed revision. Uncommitted changes stay in your checkout.</p>}
        <p className="text-sm text-muted-foreground">
          {task.worktree && <>A clean worktree can advance from <code>{task.worktree.base.slice(0, 8)}</code> to the latest local commit on the same branch. Local edits stay in place. </>}
          Node projects use an installed runtime and prepare npm dependencies offline when available.
        </p>
        {trustAgent && <p className="text-sm">Trusting this project lets {trustAgent} edit and test across direct tasks in this repository, including retries and future sessions. Revoke access from the message box.</p>}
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

export function WorktreeDetails({ task }: { task: Task }) {
  const tree = task.worktree;
  if (!tree) return null;
  return <Dialog>
    <DialogTrigger asChild>
      <Button size="xs" variant="outline" className="ml-auto"><GitBranch />Worktree</Button>
    </DialogTrigger>
    <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-3xl">
      <DialogHeader className="min-w-0 wrap-anywhere">
        <DialogTitle>{task.title} · {tree.state}</DialogTitle>
        <DialogDescription className="font-mono text-xs">{tree.path}<br />Base {tree.base}</DialogDescription>
      </DialogHeader>
      <div className="min-w-0 space-y-2">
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
        <DialogDescription>{agent.name} can edit and test in isolated worktrees across direct tasks in this repository.</DialogDescription>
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
    <span role="status">{requests.length === 1 ? "Command needs approval" : requests.length + " commands need approval"}</span>
    <Button size="xs" variant="outline" onClick={() => select(requests[0].id)}><ShieldQuestion />Review commands</Button>
    {request && task && <Dialog open onOpenChange={open => { if (!open && !busy) select(undefined); }}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto wrap-anywhere sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Run outside the sandbox?</DialogTitle>
          <DialogDescription>Only approve a command you trust. It and any scripts it runs may have full access to your Mac and network.</DialogDescription>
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
