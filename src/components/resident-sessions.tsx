import { useEffect, useState } from "react";
import { Folder, Hand, RotateCcw } from "lucide-react";
import type { Save, SessionSummary, Task, Turn } from "@/lib/residents";
import { Companion } from "./party";
import { Button } from "./ui/button";

// A new document (including a duplicate tab) gets a new capability. Never
// put it in a URL, persistent storage or a shared session snapshot.
let controller: string | undefined;
export function tabController() {
  return controller ??= crypto.randomUUID();
}

export function useSessionRoster() {
  const [rows, update] = useState<SessionSummary[]>([]);
  const [unavailable, report] = useState(false);
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const response = await fetch("/api/residents?view=sessions", {
          cache: "no-store", headers: { "x-agent-deck": "1" },
        });
        if (!response.ok) throw Error();
        const data = await response.json();
        if (!disposed) { update(data); report(false); }
      } catch {
        if (!disposed) { update([]); report(true); }
      } finally {
        if (!disposed) timer = setTimeout(poll, 2500);
      }
    }
    void poll();
    return () => { disposed = true; clearTimeout(timer); };
  }, []);
  return { rows, unavailable };
}

function category(row: SessionSummary) {
  if (row.status === "running") return "running";
  if (row.control !== "agent" || row.status === "blocked" || row.status === "approval") return "input";
  if (row.status === "failed") return "error";
  if (["idle", "queued", "paused"].includes(row.status)) return "waiting";
  return row.status;
}

export function matchesSession(row: SessionSummary, status: string) {
  return status === "all" || (status === "live"
    ? row.control !== "agent" || !["completed", "stopped"].includes(row.status)
    : category(row) === status);
}

export function ResidentRows({ rows, open }: { rows: SessionSummary[]; open: (row: SessionSummary) => void }) {
  if (!rows.length) return null;
  return <section className="party-list mb-4" aria-label="Agent sessions">
    <h3 className="text-xs font-medium">Agent sessions · {rows.length}</h3>
    {rows.map(row => {
      const folder = row.project.endsWith("/" + row.thread) ? "Agent workspace" : row.project.split("/").pop() || "/";
      const state = category(row);
      const owner = row.control === "expired" ? "Reclaim control" : row.control === "operator" ? "Intervention" : "Agent control";
      return <div key={row.taskId} className="party-card">
        <button className="party-row" onClick={() => open(row)} title={row.project}>
          <Companion id={row.thread} active={state === "running"} />
          <span className="task">
            <strong>{row.owner} · {row.title}</strong>
            <span>{owner} · {row.project}</span>
          </span>
          <span className="project">
            <strong>{row.provider}</strong>
            <span><Folder size={12} />{folder}</span>
          </span>
          <span className="condition" data-state={state}>
            <span>{row.status}</span>
            <small>Open session</small>
          </span>
        </button>
      </div>;
    })}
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
  if (!control) return null;
  const { state, mine, revision, returnedAt } = control;
  const held = active.filter(t => t.status === "queued" && t.controllerRevision == null).length;
  const description = state === "agent" ? returnedAt ? "Returned to agent · " + new Date(returnedAt).toLocaleString() : "Agent control"
    : state === "expired" ? "Disconnected. Reclaiming stops unsent operator turns."
    : !mine ? "Another tab controls this task"
    : state === "draining" ? "Waiting for the active turn to finish" : "You control this task";
  const command = { thread: task.thread, taskId: task.id, project, controlRevision: revision };
  return <div className="flex shrink-0 items-center justify-between gap-2 border-b bg-muted/40 px-3 py-1.5 text-xs sm:px-5">
    <div className="min-w-0">
      <span role="status">{description}{state !== "agent" && held > 0 && " · " + held + " queued for agent"}</span>
      {task.progress && <details key={task.id} className="mt-1 text-muted-foreground">
        <summary className="cursor-pointer truncate">Progress · {task.progress.split("\n")[0]}</summary>
        <p className="max-h-[12dvh] overflow-y-auto whitespace-pre-wrap wrap-anywhere">{task.progress}</p>
      </details>}
    </div>
    {mine ? <Button size="xs" variant="outline" disabled={busy || active.length > held}
      onClick={() => save({ action: "returnControl", ...command })}><RotateCcw />Return to agent</Button>
      : (state === "agent" || state === "expired") && <Button size="xs" variant="outline" disabled={busy}
        onClick={() => {
          if (awaitingApproval && !window.confirm("Taking control will deny the pending command. To approve it, cancel and choose Review command. Take control anyway?")) return;
          void save({ action: "intervene", ...command });
        }}><Hand />{state === "expired" ? "Reclaim control" : "Intervene"}</Button>}
  </div>;
}
