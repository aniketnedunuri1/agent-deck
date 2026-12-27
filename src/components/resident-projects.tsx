import { useState } from "react";
import { ChevronRight, Folder, FolderCog, FolderPlus } from "lucide-react";
import { desktop } from "@/lib/client";
import type { Resident, Save, FolderAccess } from "@/lib/residents";
import { toast } from "sonner";
import { permissionLabel } from "./resident-permissions";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";

type ProjectsProps = {
  agent: Resident; project: string; choose: (folder: string) => void; busy: boolean; save: Save;
};

export function ProjectBar({ agent, project, choose, busy, save }: ProjectsProps) {
  const [dialog, setDialog] = useState<"list" | "edit" | "add" | "revoke">();
  const [folder, setFolder] = useState("");
  // Pin the revision being edited while the host keeps polling for updates.
  const [editing, setEditing] = useState<FolderAccess>();
  const original = agent.access?.find(a => a.folder === editing?.folder);
  const stale = editing && original?.revision !== editing.revision;
  const list = () => { setEditing(undefined); setDialog("list"); };
  const primary = project === agent.folder;
  const adding = dialog === "add";
  const path = adding ? folder.trim() : editing?.folder ?? project;
  const duplicate = adding && agent.projects.includes(path);
  const invalid = duplicate || !path.startsWith("/");
  const projectName = (dir: string) => dir.endsWith("/" + agent.id) ? "Agent workspace" : dir.split("/").pop() || "/";
  return <div className="flex min-w-0 items-center gap-1">
    <Select value={project} onValueChange={choose} disabled={busy}>
      <SelectTrigger size="sm" aria-label="Project" title={project}
        className="min-w-0 flex-1 *:data-[slot=select-value]:min-w-0">
        <SelectValue>
          <Folder className="size-3.5 text-muted-foreground" />
          <span className="truncate">{projectName(project)}</span>
        </SelectValue>
      </SelectTrigger>
      <SelectContent position="popper" align="start" className="max-w-[min(92vw,38rem)]">
        {agent.projects.map(dir => <SelectItem key={dir} value={dir} textValue={projectName(dir)}>
          <span className="min-w-0 wrap-anywhere">
            <span className="font-medium">{projectName(dir)}</span>{dir === agent.folder && " · Primary"}
            <span className="block text-xs text-muted-foreground">{dir}</span>
          </span>
        </SelectItem>)}
      </SelectContent>
    </Select>
    <Button size="sm" variant="ghost" disabled={busy} aria-label="Approved folders" aria-haspopup="dialog" title="Approved folders"
      className="px-1.5" onClick={list}><FolderCog /><span className="hidden @3xl/chat:inline">Folders</span></Button>
    {dialog && <Dialog open onOpenChange={open => { if (!open && !busy) setDialog(undefined); }}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg" aria-live="polite">
        {dialog === "list" ? <>
          <DialogHeader>
            <DialogTitle>Approved folders</DialogTitle>
            <DialogDescription>{agent.name} works in one project per task. Choose a folder to review access.</DialogDescription>
          </DialogHeader>
          <div className="min-w-0 divide-y rounded-lg border">
            {agent.projects.map(dir => {
              const access = agent.access?.find(a => a.folder === dir);
              return <button key={dir} type="button" disabled={busy || !access}
                className="flex w-full items-center gap-3 p-3 text-left hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => { setEditing(access); setDialog("edit"); }}>
                <Folder className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 space-y-1 text-xs wrap-anywhere">
                  <span className="block text-sm font-medium">{projectName(dir)}
                    {dir === agent.folder && <span className="text-xs text-muted-foreground"> · Primary</span>}
                    {dir === project && <span className="text-xs text-primary"> · Selected</span>}
                  </span>
                  <span className="block text-muted-foreground">{dir}</span>
                  <span className="block">{access ? [access.files === "write" ? "Workspace write" : "Read only",
                    access.internet ? "Internet" : "Offline", access.verify && access.files === "write" && "Auto tests"].filter(Boolean).join(" · ")
                    : permissionLabel(agent.permissions)}</span>
                </span>
                {access && <ChevronRight className="size-4 shrink-0 text-muted-foreground" />}
              </button>;
            })}
          </div>
          <DialogFooter>
            {!primary && !agent.access && <Button variant="ghost" disabled={busy} onClick={() => setDialog("revoke")}>Revoke</Button>}
            <Button variant="ghost" onClick={() => setDialog(undefined)}>Done</Button>
            <Button disabled={busy} onClick={() => { setFolder(""); setDialog("add"); }}><FolderPlus />Add project</Button>
          </DialogFooter>
        </> : dialog === "edit" && editing ? <>
          <DialogHeader>
            <DialogTitle>Folder access</DialogTitle>
            <DialogDescription className="wrap-anywhere">{editing.folder}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 text-sm">
            <div className="grid gap-2">
              <Label htmlFor="folder-access">File permissions</Label>
              <Select value={editing.files} disabled={busy || agent.permissions.files === "read"}
                onValueChange={value => setEditing({ ...editing, files: value === "write" ? "write" : "read", verify: value === "write" && editing.verify })}>
                <SelectTrigger id="folder-access" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="read">Read only</SelectItem><SelectItem value="write">Workspace write</SelectItem></SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">{agent.permissions.files === "read"
                ? "The agent profile limits all folders to read only."
                : "Workspace write allows edits in a task worktree. Write approvals still apply."}</p>
            </div>
            <label className="flex items-start gap-2.5">
              <input type="checkbox" className="mt-1 size-4 shrink-0 accent-primary" disabled={busy}
                checked={editing.internet} onChange={e => setEditing({ ...editing, internet: e.target.checked })} />
              <span>Internet access
                <span className="mt-1 block text-xs text-muted-foreground">Allow Codex web searches and npm downloads for isolated tests. Queries and package names may be shared externally. Shell networking stays restricted.</span>
              </span>
            </label>
            <label className="flex items-start gap-2.5">
              <input type="checkbox" className="mt-1 size-4 shrink-0 accent-primary" disabled={busy || editing.files === "read"}
                checked={editing.verify && editing.files === "write"} onChange={e => setEditing({ ...editing, verify: e.target.checked })} />
              <span>Run isolated tests automatically
                <span className="mt-1 block text-xs text-muted-foreground">Run Node checks and available headless browser tests in Docker. Trusted writes can use one extra Codex turn to fix failing tests.</span>
              </span>
            </label>
            {stale ? <p role="alert" className="text-xs text-destructive">Access changed. Reopen the folder to review it again.</p>
              : <p className="text-xs text-muted-foreground">Saving stops pending work in this folder. Native tasks will require a fresh thread from their checkpoint.</p>}
          </div>
          <DialogFooter className="gap-2">
            {editing.folder !== agent.folder && <Button className="mr-auto" variant="destructive" disabled={busy || stale}
              onClick={() => setDialog("revoke")}>Revoke</Button>}
            <Button variant="ghost" disabled={busy} onClick={list}>Back</Button>
            <Button disabled={busy || stale || (original?.files === editing.files && original.internet === editing.internet && original.verify === editing.verify)}
              onClick={async () => {
                if (await save({ action: "folderAccess", thread: agent.id, access: editing })) {
                  setDialog(undefined);
                  toast.success("Folder access updated");
                }
              }}>Save access</Button>
          </DialogFooter>
        </> : <form className="grid min-w-0 gap-4 wrap-anywhere" onSubmit={async event => {
          event.preventDefault();
          if (busy || invalid || (!adding && (stale || !agent.projects.includes(path) || path === agent.folder))) return;
          const { provider, model, runner, permissions } = agent;
          if (await save(adding
            ? { action: "addProject", thread: agent.id, folder: path, expectedRoute: { folder: agent.folder, provider, model, runner, permissions } }
            : { action: "revokeProject", thread: agent.id, folder: path })) {
            setDialog(undefined);
            if (adding || path === project) choose(adding ? path : agent.folder);
          }
        }}>
          <DialogHeader>
            <DialogTitle>{adding ? "Add project" : "Revoke project access?"}</DialogTitle>
            <DialogDescription>
              {adding
                ? agent.name + " starts with the profile’s file permissions. Internet and automatic tests start off. Tasks, facts and conversations stay separate."
                : "Stop " + agent.name + "’s pending work in this project. Other projects keep running. Files and history stay on disk."}
            </DialogDescription>
          </DialogHeader>
          {adding ? <div className="grid min-w-0 gap-2">
            <Label htmlFor="project-folder">Trusted project folder</Label>
            <div className="flex min-w-0 gap-2">
              <Input id="project-folder" spellCheck={false} placeholder="Absolute path" required maxLength={4096}
                value={folder} readOnly={busy} onChange={e => setFolder(e.target.value)} />
              {desktop() && <Button type="button" variant="outline" disabled={busy} onClick={async () => {
                const selected = await desktop()?.pickFolder(folder || agent.folder);
                if (selected) setFolder(selected);
              }}>Browse</Button>}
            </div>
            {duplicate && <p className="text-xs text-destructive" role="alert">This project is already approved.</p>}
            <p className="text-xs text-muted-foreground">{permissionLabel(agent.permissions)}</p>
          </div> : null}
          {path && <p className="rounded-lg bg-muted p-3 font-mono text-xs">{path}</p>}
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={busy} onClick={list}>Cancel</Button>
            <Button disabled={busy || invalid || stale} variant={adding ? "default" : "destructive"}>
              {adding ? "Approve project" : "Revoke project"}
            </Button>
          </DialogFooter>
        </form>}
      </DialogContent>
    </Dialog>}
  </div>;
}
