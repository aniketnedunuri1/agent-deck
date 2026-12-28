"use client";

import { useState } from "react";
import ignore from "ignore";
import { ArrowLeft, Folder, FolderPlus, MessageSquare, Plus, Settings2 } from "lucide-react";
import { toast } from "sonner";
import type { Resident, Save, SessionSummary, SharedProject, Snapshot } from "@/lib/residents";
import { Companion } from "./party";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";

export function ProjectSelect({ projects, value, choose, busy }: {
  projects: SharedProject[]; value: string; choose: (folder: string) => void; busy?: boolean;
}) {
  return <label className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-lg border bg-background px-3 text-sm">
    <Folder className="size-4 shrink-0 text-muted-foreground" />
    <select aria-label="Project" className="min-w-0 flex-1 truncate bg-background" disabled={busy}
      value={value} onChange={e => choose(e.target.value)}>
      {projects.map(p => <option key={p.folder} value={p.folder}>{p.name}</option>)}
    </select>
  </label>;
}

const skip = /^(?:\.git|\.codex|\.claude|\.ssh|\.env.*|\.npmrc|\.netrc|\.aws|\.config|\.vercel|\.venv|\.next|\.cache|auth\.json|credentials.*|secrets?\..*|id_rsa.*|id_ed25519.*|.*\.(?:pem|key|p12|pfx|sqlite.*|log)|node_modules|coverage|dist|build|\.DS_Store)$/i;
const relative = (f: File) => f.webkitRelativePath.split("/").slice(1).join("/");

async function included(files: File[]) {
  const rules = new Map<string, ReturnType<typeof ignore>>();
  const candidates = files.filter(f => relative(f) && !relative(f).split("/").some(part => skip.test(part)));
  for (const file of candidates.filter(f => f.name === ".gitignore")) {
    rules.set(relative(file).slice(0, -10), ignore().add(await file.text()));
  }
  return candidates.filter(f => {
    const path = relative(f);
    for (const [dir, rule] of rules) if (path.startsWith(dir) && rule.ignores(path.slice(dir.length))) return false;
    return true;
  });
}

async function encode(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return {path: relative(file), content: btoa(binary)};
}

export function NewProject({ close, created }: { close: () => void; created: (folder: string) => void }) {
  const [name, setName] = useState("");
  const [files, setFiles] = useState<File[]>();
  const [busy, setBusy] = useState(false);
  const [error, report] = useState("");
  const size = files?.reduce((sum, file) => sum + file.size, 0) ?? 0;
  async function pick(selected: File[]) {
    if (!selected.length) return;
    report(""); setBusy(true); setFiles([]);
    setName(selected[0].webkitRelativePath.split("/")[0]);
    try {
      const ready = await included(selected);
      if (!ready.length) throw Error("No eligible files. Choose another folder.");
      if (ready.length > 10000 || ready.reduce((n, f) => n + f.size, 0) > 48 * 1024 ** 2)
        throw Error("Choose up to 10,000 files and 48 MB.");
      setFiles(ready);
    } catch (e) { report(e instanceof Error ? e.message : "Could not read folder."); }
    finally { setBusy(false); }
  }
  async function create() {
    setBusy(true); report("");
    try {
      const payload = [];
      for (const file of files ?? []) payload.push(await encode(file));
      const response = await fetch("/api/projects", {method:"POST", redirect:"error",
        headers: {"x-agent-deck":"1","content-type":"application/json"},
        body: JSON.stringify({name:name.trim(), files:payload})});
      const result = await response.json();
      if (!response.ok) throw Error(result.error);
      created(result.folder);
    } catch (e) { report(e instanceof Error ? e.message : "Could not connect project."); }
    finally { setBusy(false); }
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
      <DialogHeader><DialogTitle>New project</DialogTitle>
        <DialogDescription>Start empty or import a trusted folder once. Both devices will use the files on your private server. The original folder stays unchanged.</DialogDescription>
      </DialogHeader>
      <label className="grid gap-2 text-sm">Import folder (optional)
        <Input type="file" {...{ webkitdirectory: "" }} multiple disabled={busy}
          onChange={event => void pick(Array.from(event.target.files ?? []))} />
      </label>
      <label className="grid gap-2 text-sm">Project name
        <Input disabled={busy} value={name} maxLength={80} onChange={event => setName(event.target.value)} />
      </label>
      {!!files?.length && <details className="text-sm"><summary className="cursor-pointer">Review {files.length} files · {(size / 1024 ** 2).toFixed(1)} MB</summary>
        <p className="my-2">Check for secrets. Common credential files, ignored paths and build outputs are skipped.</p>
        <ul className="max-h-36 overflow-auto text-xs">{files.map(file => <li key={relative(file)}>{relative(file)}</li>)}</ul>
      </details>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <DialogFooter><Button disabled={busy || !name.trim() || files?.length === 0} onClick={create}>
        {busy ? "Working…" : files ? "Import project" : "Create project"}
      </Button></DialogFooter>
    </DialogContent>
  </Dialog>;
}

export async function openProject(agent: Resident, folder: string, save: Save) {
  if (agent.projects.includes(folder)) return true;
  const {provider, model, runner, permissions} = agent;
  return save({action:"addProject",thread:agent.id,folder,expectedRoute:{provider,model,runner,permissions,folder:agent.folder}});
}

export function SharedSidebar({ close, data, roster, thread, selected, folder, choose, save, busy, open, create, group, configure, refresh }: {
  close: () => void; data: Snapshot; roster: SessionSummary[]; thread: string; selected?: string; folder: string;
  choose: (folder: string) => void; save: Save; busy: boolean; open: (thread: string, task?: string, project?: string) => void;
  create: () => void; group: () => void; configure: () => void; refresh: () => void;
}) {
  const [adding, add] = useState(false);
  const [provider, setProvider] = useState<"codex" | "claude">("codex");
  const projects = data.projects!;
  const agents = data.agents.filter(a => !a.chat);
  const chats = new Set(data.agents.filter(a => a.chat).map(a => a.id));
  const recent = roster.filter(r => !r.archived && (r.updatedAt || chats.has(r.thread)));
  const rows = recent.filter(r => r.project === folder);
  const title = (r: SessionSummary) => r.general ? r.owner : r.title;
  return <>
    <header className="flex h-16 shrink-0 items-center justify-between px-4">
      <Button variant="ghost" size="sm" onClick={close}><ArrowLeft />Agent Deck</Button>
      <Button variant="ghost" size="icon" aria-label="Settings" onClick={configure}><Settings2 /></Button>
    </header>
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-3 pb-4">
      <div className="grid gap-2">
        <div className="flex gap-1"><ProjectSelect projects={projects} value={folder} busy={busy} choose={choose} />
          <Button variant="ghost" size="icon" className="size-10" title="New project" aria-label="New project" onClick={() => add(true)}><FolderPlus /></Button>
        </div>
        <div className="flex gap-1">
        <Button className="h-10 flex-1" disabled={busy || !projects.some(p => p.folder===folder)}
          onClick={() => save({action:"chat",provider,project:folder})}><Plus />New chat</Button>
        <select aria-label="Chat provider" className="rounded-lg border bg-background px-2 text-xs" value={provider}
          onChange={event => setProvider(event.target.value === "claude" ? "claude" : "codex")}>
          <option value="codex">Codex</option><option value="claude">Claude</option>
        </select></div>
      </div>
      <section>
        <div className="flex items-center justify-between pl-2"><h2 className="font-medium">Persistent agents</h2>
          <Button variant="ghost" size="icon" aria-label="New agent" title="New agent" onClick={create}><Plus /></Button>
        </div>
        {!agents.length && <Button variant="ghost" onClick={create}>Create an agent</Button>}
        {agents.map(agent => {
          const last = rows.find(r => r.thread === agent.id);
          return <button key={agent.id} className="flex min-h-12 w-full items-center gap-3 rounded-lg px-2 text-left hover:bg-sidebar-accent aria-pressed:bg-sidebar-accent [&_.buddy]:size-9"
            disabled={busy} aria-pressed={thread === agent.id} onClick={async () => {
              if (await openProject(agent,folder,save)) open(agent.id,last?.taskId,folder);
            }}>
            <Companion id={agent.id} active={last?.status==="running"} /><span className="truncate">{agent.name}</span>
            {agent.paused && <small className="ml-auto text-muted-foreground">Paused</small>}
          </button>;
        })}
      </section>
      <section className="grid gap-1">
        <h2 className="mb-1 px-2 text-sm font-medium">Recent chats</h2>
        {!recent.length && <p className="px-2 text-sm text-muted-foreground">Your conversations will appear here.</p>}
        {recent.map(r => <button key={r.taskId} aria-current={r.taskId===selected ? "page" : undefined}
          className="flex min-h-12 w-full items-center gap-2 rounded-lg px-2 py-1 text-left hover:bg-sidebar-accent aria-[current=page]:bg-sidebar-accent"
          onClick={() => open(r.thread,r.taskId,r.project)}>
          <MessageSquare className="size-4 shrink-0 text-muted-foreground" />
          <span className="grid min-w-0 gap-0.5"><span className="truncate">{title(r)}</span>
            <span className="truncate text-xs text-muted-foreground">{projects.find(p => p.folder===r.project)?.name} · {r.status === "completed" ? "Done" : r.status}</span></span>
        </button>)}
      </section>
      {agents.length >= 2 && <section><Button variant="ghost" onClick={group}><Plus />New group</Button>
        {data.rooms.map(room => <Button key={room.id} variant="ghost" className="w-full justify-start" onClick={() => open(room.id)}>{room.name}</Button>)}
      </section>}
    </div>
    <footer className="flex items-center gap-2 border-t px-5 py-4 text-xs text-muted-foreground">
      <span className={data.online ? "size-2 rounded-full bg-emerald-500" : "size-2 rounded-full bg-amber-500"} />
      {data.online ? "Cloud online" : "Worker offline"} {data.capacity.running > 0 && " · "+data.capacity.running+" working"}
    </footer>
    {adding && <NewProject close={() => add(false)} created={next => {
      add(false); choose(next); refresh(); toast.success("Project ready");
    }} />}
  </>;
}
