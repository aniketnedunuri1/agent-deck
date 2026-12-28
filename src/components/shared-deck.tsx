"use client";

import { useState } from "react";
import { FolderPlus } from "lucide-react";
import type { ClientSession } from "@/lib/client";
import type { Partner } from "@/lib/progression";
import type { SessionSummary, SharedProject } from "@/lib/residents";
import { NewProject, ProjectSelect } from "./shared-sidebar";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";

export type Dashboard = {
  rows: (SessionSummary & { partnerId?: string })[];
  projects: SharedProject[];
  partners: Partner[];
  online: boolean;
};

// Only regular chats use the terminal-style cards. Their keys are immutable
// task IDs and all actions resolve back to the original thread and project.
export function dashboardChats(data: Dashboard): ClientSession[] {
  const names = new Map(data.projects.map(p => [p.folder,p.name]));
  return data.rows.flatMap((row): ClientSession[] => {
    if (!row.partnerId || row.archived || row.provider === "compatible") return [];
    const { status, updatedAt } = row;
    return [{
      key: row.taskId, partnerId: row.partnerId, agent: row.provider,
      cwd: names.get(row.project) ?? row.project, title: row.general ? row.owner : row.title,
      startedAt: updatedAt, updatedAt, live: true, hasTranscript: false,
      status: status === "running" || status === "queued" ? "running" :
        status === "stopped" ? "stopped" : status === "completed" ? "completed" : "waiting",
      attention: row.control !== "agent" || status === "approval" || status === "blocked" ? "input" :
        status === "failed" ? "error" : undefined,
      lastMessage: status === "queued" ? "Queued" : status === "paused" ? "Paused" : undefined,
    }];
  });
}

export function SharedTask({ dashboard, close, refresh, open }: {
  dashboard?: Dashboard; close: () => void; refresh: () => void; open: (row: SessionSummary) => void;
}) {
  const [folder, select] = useState("");
  const [adding, add] = useState(false);
  const [provider, change] = useState("codex");
  const [error, report] = useState("");
  const [busy, setBusy] = useState(false);
  const projects = dashboard?.projects ?? [];
  const project = folder || projects[0]?.folder;
  const ready = projects.some(p => p.folder === project);
  async function start() {
    setBusy(true);
    report("");
    try {
      const response = await fetch("/api/residents", {
        method:"POST", redirect:"error", headers:{"x-agent-deck":"1","content-type":"application/json"},
        body:JSON.stringify({action:"chat", project, provider}),
      });
      const result = await response.json();
      if (!response.ok) throw Error(result.error || "Couldn't start the chat.");
      refresh();
      const roster = await fetch("/api/residents?view=sessions", {headers:{"x-agent-deck":"1"},cache:"no-store"});
      const rows: SessionSummary[] = roster.ok ? await roster.json() : [];
      const chat = rows.find(r => r.thread === result.id && r.project === project && r.general);
      if (!chat) throw Error("Check Active sessions for your new chat.");
      open(chat);
    } catch (e) {
      report(e instanceof Error ? e.message : "Check your connection and Active sessions.");
    } finally { setBusy(false); }
  }
  if (adding) return <NewProject close={() => add(false)} created={next => {
    select(next); add(false); refresh();
  }} />;
  return <Dialog open onOpenChange={value => { if (!value && !busy) close(); }}>
    <DialogContent className="sm:max-w-md">
      <DialogHeader><DialogTitle>New task</DialogTitle>
        <DialogDescription>Choose a project to continue on any device.</DialogDescription>
      </DialogHeader>
      <div className="flex gap-2">
        <ProjectSelect projects={projects} value={ready ? project : ""} choose={select} busy={busy} />
        <Button variant="outline" disabled={busy} onClick={() => add(true)}><FolderPlus />New project</Button>
      </div>
      <label className="grid gap-2 text-sm">Agent
        <select className="h-10 rounded-lg border bg-background px-3" value={provider} disabled={busy}
          onChange={event => change(event.target.value)}>
          <option value="codex">Codex</option><option value="claude">Claude Code</option>
        </select>
      </label>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <DialogFooter>
        <Button disabled={busy || !ready} onClick={start}>{busy ? "Starting…" : "New chat"}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
