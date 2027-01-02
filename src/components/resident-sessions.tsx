import { ago, deckFetch } from "@/lib/client";
import { useCallback, useEffect, useState } from "react";
import { Bot, ChevronRight, Folder, Hand, RotateCcw } from "lucide-react";
import type { Dashboard } from "./shared-deck";
import type { Save, SessionSummary, Task, Turn } from "@/lib/residents";
import { agentInfo } from "@/lib/types";
import { Companion } from "./party";
import { Button } from "./ui/button";

// A new document (including a duplicate tab) gets a new capability. Never
// put it in a URL, persistent storage or a shared session snapshot.
let controller: string | undefined;
export function tabController() {
  return controller ??= crypto.randomUUID();
}

export function useSessionRoster(shared = false) {
  const [updated, setUpdated] = useState(0);
  const [dashboard, setDashboard] = useState<Dashboard>();
  const [rows, update] = useState<SessionSummary[]>([]);
  const [unavailable, report] = useState(false);
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const response = await deckFetch(shared ? "/api/residents?view=dashboard" : "/api/residents?view=sessions", {
          cache: "no-store", headers: { "x-agent-deck": "1" },
        });
        if (!response.ok) throw Error();
        const data = await response.json();
        if (!disposed) {
          if (shared) { setDashboard(data); setUpdated(Date.now()); }
          update(shared ? data.rows : data); report(false);
        }
      } catch {
        if (!disposed) { if (!shared) update([]); report(true); }
      } finally {
        if (!disposed) timer = setTimeout(poll, 2500);
      }
    }
    void poll();
    return () => { disposed = true; clearTimeout(timer); };
  }, [revision, shared]);
  const reload = useCallback(() => refresh(n => n + 1), []);
  return { dashboard, rows, updated, unavailable, refresh: reload };
}

export function residentCategory(row: SessionSummary) {
  if (row.status === "running") return "running";
  if (row.control !== "agent" || row.status === "blocked" || row.status === "approval") return "input";
  if (row.status === "failed") return "error";
  if (row.status === "completed" || row.status === "stopped") return row.status;
  return "waiting";
}

export function matchesSession(row: SessionSummary, status: string) {
  if (status === "live" && row.general && !row.pinned && !row.updatedAt &&
      row.status === "idle" && row.control === "agent") return false;
  return status === "all" || (status === "live"
    ? row.control !== "agent" || !["completed", "stopped"].includes(row.status)
    : residentCategory(row) === status);
}

export function ContextMeter({ value, shared }: { value?: number; shared?: boolean }) {
  if (value == null) return null;
  const description = shared
    ? `${value}% recent chat space left. The worker carries up to 30 complete exchanges within 8 MiB. Older messages stay saved.`
    : `Estimated context remaining: ${value}%`;
  return <meter title={description} aria-label="Estimated context remaining" aria-valuetext={description}
    max={100} value={value} low={20} high={50} optimum={100}/>;
}

const collapsedKey = "agent-deck.agent-sessions-collapsed";

export function ResidentRows({ rows, open, projects }: { projects?: Dashboard["projects"]; rows: SessionSummary[]; open: (row: SessionSummary) => void }) {
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem(collapsedKey) === "true"; }
    catch { return false; }
  });
  function toggle() {
    setCollapsed(!collapsed);
    try { localStorage.setItem(collapsedKey, String(!collapsed)); }
    catch { /* Keep the in-memory preference when storage is unavailable. */ }
  }
  if (!rows.length) return null;
  return <section className="party-list mb-5" aria-label="Agent sessions">
    <h2>
      <button type="button" className="session-heading w-full cursor-pointer hover:bg-muted hover:text-foreground"
        aria-expanded={!collapsed} onClick={toggle}>
        <ChevronRight size={15} className={collapsed ? "" : "rotate-90"} />
        <Bot size={16} /> Agent sessions <span className="session-count">{rows.length}</span>
      </button>
    </h2>
    {!collapsed && <div className="session-group">
      {rows.map(row => {
        const folder = row.project.endsWith("/" + row.thread) ? "Agent workspace" : row.project.split("/").pop() || "/";
        const project = projects?.find(p => p.folder === row.project)?.name;
        const state = residentCategory(row);
        const owner = row.control === "expired" ? "Chat paused" : row.control === "operator" ? "Intervention" : "Agent control";
        return <div key={row.taskId} className="party-card">
          <button className="party-row" data-session-key={row.taskId} onClick={() => open(row)} title={project ?? row.project}>
            <Companion id={row.thread} active={state === "running"} />
            <span className="task">
              <strong>{row.owner} · {row.title}</strong>
              <span>{owner}</span>
            </span>
            <span className="project">
              <strong>{row.provider === "compatible" ? "Compatible API" : agentInfo(row.provider).label}</strong>
              <span><Folder size={12} />{project ?? folder}</span>
            </span>
            <span className="condition" data-state={state}>
              <span>{row.status}</span>
              {row.updatedAt > 0 && <small title={new Date(row.updatedAt).toLocaleString()}>{ago(row.updatedAt)}</small>}
              <ContextMeter value={row.context} shared/>
            </span>
          </button>
        </div>;
      })}
    </div>}
  </section>;
}

export function canSend(task?: Task) {
  const control = task?.control;
  return !control || control.state === "agent" || (control.mine && control.state === "operator");
}

export function SessionBar({ task, project, active, busy, save, awaitingApproval }: {
  awaitingApproval?: boolean;
  task: Task; project: string; active: Turn[]; busy: boolean; save: Save;
}) {
  const control = task.control;
  if (!control || control.state === "agent") return null;
  const { state, mine, revision } = control;
  const held = active.filter(t => t.status === "queued" && t.controllerRevision == null).length;
  const unsent = active.filter(t => t.status === "queued" && t.controllerRevision != null).length;
  const resume = state === "expired" && !active.length;
  const description = resume ? "Chat paused after manual control expired." : state === "expired"
    ? "Manual control expired. Take control to resume this task." + (unsent ? " This cancels your unsent messages." : "")
    : !mine ? "Another tab controls this task"
    : state === "draining" ? "Waiting for the current reply before handing you control" : "You control this task";
  const command = { thread: task.thread, taskId: task.id, project, controlRevision: revision };
  return <div className="flex shrink-0 items-center justify-between gap-2 border-b bg-muted/40 px-3 py-1.5 text-xs sm:px-5">
    <span role="status">{description}{held > 0 && " · " + held + " queued for agent"}</span>
    {resume ? <Button size="xs" variant="outline" disabled={busy}
      onClick={() => save({ action: "resumeChat", ...command })}><RotateCcw />Resume chat</Button>
      : mine ? <Button size="xs" variant="outline" disabled={busy || active.length > held}
      onClick={() => save({ action: "returnControl", ...command })}><RotateCcw />Return to agent</Button>
      : state === "expired" && <Button size="xs" variant="outline" disabled={busy}
        onClick={() => {
          if (awaitingApproval && !window.confirm("Taking control will deny the pending command. To approve it, cancel and choose Review command. Take control anyway?")) return;
          void save({ action: "intervene", ...command });
        }}><Hand />Take control</Button>}
  </div>;
}
