import { useState } from "react";
import { Folder, FolderPlus } from "lucide-react";
import { desktop } from "@/lib/client";
import type { Resident, Save, Task } from "@/lib/residents";
import { TaskLocation } from "./resident-location";
import { permissionLabel } from "./resident-permissions";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";

type ProjectsProps = {
  agent: Resident; task: Task; project: string; choose: (folder: string) => void; busy: boolean; save: Save;
};

export function ProjectBar({ agent, task, project, choose, busy, save }: ProjectsProps) {
  const [dialog, setDialog] = useState<"add" | "revoke">();
  const [folder, setFolder] = useState("");
  const primary = project === agent.folder;
  const adding = dialog === "add";
  const path = adding ? folder.trim() : project;
  const duplicate = adding && agent.projects.includes(path);
  const invalid = duplicate || !path.startsWith("/");
  const projectName = (dir: string) => dir.endsWith("/" + agent.id) ? "Agent workspace" : dir.split("/").pop() || "/";
  return <div className="@container flex min-w-0 shrink-0 flex-wrap items-center gap-1 border-b px-3 py-1.5 sm:px-5">
    <Select value={project} onValueChange={choose} disabled={busy}>
      <SelectTrigger size="sm" aria-label="Project" title={project}
        className="min-w-0 flex-1 *:data-[slot=select-value]:min-w-0 @3xl:max-w-60">
        <SelectValue>
          <Folder className="size-3.5 text-muted-foreground" />
          <span className="truncate">{projectName(project)}</span>
          {primary && <span className="hidden shrink-0 text-xs text-muted-foreground @4xl:inline">Primary</span>}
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
    <TaskLocation key={JSON.stringify([task.id, task.worktree?.base, task.worktree?.state, task.worktree?.delivery?.number, task.latestTurnId])}
      task={task} project={project} write={agent.permissions.files === "write"} />
    <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setFolder(""); setDialog("add"); }}>
      <FolderPlus />Add project
    </Button>
    {!primary && <Button size="sm" variant="ghost" disabled={busy} onClick={() => setDialog("revoke")}>Revoke</Button>}
    {dialog && <Dialog open onOpenChange={open => { if (!open && !busy) setDialog(undefined); }}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg">
        <form className="grid min-w-0 gap-4 wrap-anywhere" onSubmit={async event => {
          event.preventDefault();
          if (busy || invalid) return;
          const { provider, model, runner, permissions } = agent;
          if (await save(adding
            ? { action: "addProject", thread: agent.id, folder: path, expectedRoute: { folder: agent.folder, provider, model, runner, permissions } }
            : { action: "revokeProject", thread: agent.id, folder: path })) {
            setDialog(undefined);
            choose(adding ? path : agent.folder);
          }
        }}>
          <DialogHeader>
            <DialogTitle>{adding ? "Add project" : "Revoke project access?"}</DialogTitle>
            <DialogDescription>
              {adding
                ? agent.name + " will use the same instructions and permissions here. Tasks, facts and conversations stay separate. Routines and saved notes apply only to the primary project."
                : "Stop " + agent.name + "’s pending work in this project and return to the primary project. Other projects keep running. Files and history stay on disk."}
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
            <Button type="button" variant="ghost" disabled={busy} onClick={() => setDialog(undefined)}>Cancel</Button>
            <Button disabled={busy || invalid} variant={adding ? "default" : "destructive"}>
              {adding ? "Approve project" : "Revoke project"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>}
  </div>;
}
