"use client";

import { deckFetch } from "@/lib/client";
import { useState } from "react";
import ignore from "ignore";
import { Folder } from "lucide-react";
import type { Resident, Save, SharedProject, Repository } from "@/lib/residents";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";

export function projectGroups(projects: SharedProject[]) {
  return ["Workspace","GitHub projects","Other folders","Archived"].map(label=>({
    label, items:projects.filter(p=>(p.group ?? "Other folders")===label),
  })).filter(group=>group.items.length);
}

export function ProjectIcon({github}:{github?:boolean}) {
  return github ? <svg viewBox="0 0 16 16" aria-label="GitHub" className="size-4 shrink-0 fill-current">
    <path d="M8 0a8 8 0 0 0-2.53 15.59c.4.07.55-.17.55-.38v-1.49c-2.23.49-2.7-.94-2.7-.94-.36-.92-.89-1.17-.89-1.17-.73-.5.06-.49.06-.49.8.06 1.23.83 1.23.83.72 1.23 1.88.88 2.34.67.07-.52.28-.87.51-1.07-1.78-.2-3.65-.89-3.65-3.96 0-.87.31-1.59.83-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.22 2.2.82a7.65 7.65 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.52.56.83 1.28.83 2.15 0 3.08-1.88 3.75-3.66 3.95.29.25.54.74.54 1.49v2.18c0 .21.15.46.55.38A8 8 0 0 0 8 0Z"/>
  </svg> : <Folder className="size-4 shrink-0 text-muted-foreground"/>;
}

export function ProjectSelect({ projects, value, choose, busy }: {
  projects: SharedProject[]; value: string; choose: (folder: string) => void; busy?: boolean;
}) {
  return <label className="project-select flex h-10 min-w-0 flex-1 items-center gap-2 rounded-lg border bg-background px-3 text-sm">
    <ProjectIcon github={!!projects.find(p=>p.folder===value)?.repository}/>
    <select aria-label="Project" className="h-full min-w-0 flex-1 truncate bg-background font-medium outline-none" disabled={busy}
      value={value} onChange={e => choose(e.target.value)}>
      {!projects.some(p=>p.folder===value) && <option disabled value={value}>{value ? "Project unavailable" : "Select project"}</option>}
      {projectGroups(projects).map(({label,items})=><optgroup key={label} label={label}>
        {items.map(p=><option key={p.folder} value={p.folder}>{p.name}{p.repository?.revoked && " · Disconnected"}</option>)}
      </optgroup>)}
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

export function NewProject({ close, created, repositories=[] }: { repositories?: Repository[]; close: () => void; created: (folder: string) => void }) {
  const [repository, select]=useState<Repository>();
  const [consent, confirmStorage]=useState(false);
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
      const response = await deckFetch("/api/projects", {method:"POST", redirect:"error",
        headers: {"x-agent-deck":"1","content-type":"application/json"},
        body: JSON.stringify(repository ? {name:name.trim(),repository,consent} : {name:name.trim(),files:payload})});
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
      {!!repositories.length && <label className="grid gap-2 text-sm">GitHub repository
        <select className="h-10 min-w-0 rounded-lg border bg-background px-2" disabled={busy} value={repository?.id ?? ""}
          onChange={event=>{
            const selected=repositories.find(item=>item.id===Number(event.target.value));
            select(selected); confirmStorage(false); setFiles(undefined); setName(selected?.name.split("/")[1] ?? "");
          }}>
          <option value="">No repository</option>
          {repositories.map(r=><option key={r.id} value={r.id}>{r.name} · {r.branch}</option>)}
        </select>
      </label>}
      {repository ? <label className="flex items-start gap-2 text-sm">
        <input className="mt-1" type="checkbox" checked={consent} onChange={e=>confirmStorage(e.target.checked)}/>
        Allow the private server to fetch and keep {repository.name} for Cloud tasks. Publishing requires separate approval.
      </label> : <label className="grid gap-2 text-sm">Import folder (optional)
        <Input type="file" {...{ webkitdirectory: "" }} multiple disabled={busy}
          onChange={event => void pick(Array.from(event.target.files ?? []))} />
      </label>}
      <label className="grid gap-2 text-sm">Project name
        <Input disabled={busy} value={name} maxLength={80} onChange={event => setName(event.target.value)} />
      </label>
      {!!files?.length && <details className="text-sm"><summary className="cursor-pointer">Review {files.length} files · {(size / 1024 ** 2).toFixed(1)} MB</summary>
        <p className="my-2">Check for secrets. Common credential files, ignored paths and build outputs are skipped.</p>
        <ul className="max-h-36 overflow-auto text-xs">{files.map(file => <li key={relative(file)}>{relative(file)}</li>)}</ul>
      </details>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <DialogFooter><Button disabled={busy || (!!repository && !consent) || !name.trim() || files?.length === 0} onClick={create}>
        {busy ? "Working…" : repository ? "Connect repository" : files ? "Import project" : "Create project"}
      </Button></DialogFooter>
    </DialogContent>
  </Dialog>;
}

export async function openProject(agent: Resident, folder: string, save: Save) {
  if (agent.projects.includes(folder)) return true;
  const {provider, model, runner, permissions} = agent;
  return save({action:"addProject",thread:agent.id,folder,expectedRoute:{provider,model,runner,permissions,folder:agent.folder}});
}
