"use client";

import { deckFetch } from "@/lib/client";
import { NewSessionDialog } from "./new-session-dialog";
import type { ClientSession } from "@/lib/client";
import type { AgentId } from "@/lib/types";
import type { Partner } from "@/lib/progression";
import type { SessionSummary, SharedProject, Routing } from "@/lib/residents";

export type Dashboard = Routing & {
  defaultEdits?: boolean;
  rows: (SessionSummary & { partnerId?: string; lastMessage?: string; lastRole?: ClientSession['lastRole']; label?: string; startedAt?: number; closed?: boolean; unseen?: number })[];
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
      key: row.taskId, sharedTask: true, partnerId: row.partnerId, agent: row.provider,
      cwd: names.get(row.project) ?? row.project, title: row.label || (row.general ? row.owner : row.title),
      startedAt: row.startedAt ?? updatedAt, updatedAt, finishedAt: row.unseen, live: !row.closed, hasTranscript: true,
      status: row.closed ? "completed" : status === "running" || status === "queued" ? "running" :
        status === "stopped" ? "stopped" : "waiting",
      attention: row.control !== "agent" || status === "approval" || status === "blocked" ? "input" :
        status === "failed" ? "error" : undefined,
      context: row.context, lastRole: row.lastRole,
      lastMessage: status === "queued" ? row.execution==="local" && !data.mac?.online ? "Waiting for Mac" : "Queued" : status === "paused" ? "Paused" : row.lastMessage,
    }];
  });
}

async function post(body: object) {
  const response = await deckFetch("/api/residents", {
    method:"POST", redirect:"error", headers:{"x-agent-deck":"1","content-type":"application/json"},
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || "Unable to update the chat.");
  return result.id as string;
}

export function changeCard(id: string, change: "rename" | "close" | "restore" | "read", name?: string, seen?: number) {
  return post({action:"chatCard", id, change, name, seen});
}

export function SharedTask({ defaultAgent, dashboard, close, refresh, open, current, local, startTeam, onTeam, onLaunched }: {
  dashboard?: Dashboard; close: () => void; refresh: () => void; open: (row: SessionSummary) => void;
  defaultAgent?: AgentId; current?: SessionSummary; local?: {installed: AgentId[]; home:string; recentDirs:string[]};
  startTeam: boolean; onTeam: (id:string) => void;
  onLaunched: (launchId:string) => void;
}) {
  const projects = dashboard?.projects ?? [];
  return <NewSessionDialog open onOpenChange={value => { if (!value) close(); }}
    defaultAgent={defaultAgent} installed={["codex","claude"]} sessions={dashboard ? dashboardChats(dashboard) : []}
    initialFolder={projects.find(p => p.folder === current?.project)?.name}
    recentDirs={projects.map(p => p.name)} home="" startTeam={startTeam} onTeam={onTeam} onLaunched={onLaunched}
    shared={{ projects, local, refresh, repositories:dashboard?.repositories, routing:dashboard?.routing, mac:dashboard?.mac, defaultEdits:dashboard?.defaultEdits, start: async (project,provider,prompt,review,useDefaultEdits,execution,requestId) => {
      const id = await post({action:"chat", project, provider, prompt, review, useDefaultEdits, execution, requestId});
      refresh();
      const roster = await deckFetch("/api/residents?view=sessions", {headers:{"x-agent-deck":"1"}, cache:"no-store"});
      const rows: SessionSummary[] = roster.ok ? await roster.json() : [];
      const chat = rows.find(r => r.thread === id && r.project === project && r.general);
      if (!chat) { close(); throw Error("Check Active sessions for your new chat."); }
      open(chat);
    }}} />;
}
