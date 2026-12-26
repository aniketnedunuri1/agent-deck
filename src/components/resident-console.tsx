import { useLayoutEffect, useRef, useState } from "react";
import { Check, CircleAlert, CircleDashed, Clock3, Terminal } from "lucide-react";
import type { SessionSummary, Turn } from "@/lib/residents";
import { cn } from "@/lib/utils";
import { Button } from "./ui/button";

export function working(row: SessionSummary) {
  return row.status === "running" || row.status === "approval" || row.status === "queued";
}

const labels = {
  running: "Running", approval: "Needs approval", queued: "Queued", completed: "Done",
  stopped: "Stopped", idle: "Idle", failed: "Failed", blocked: "Needs attention", paused: "Paused",
};

function Pulse() {
  return <span aria-hidden className="relative inline-flex size-2 shrink-0 rounded-full bg-sky-500">
    <span className="absolute inset-0 rounded-full bg-sky-400 opacity-60 motion-safe:animate-ping" />
  </span>;
}

export function TaskLinks({ rows, selected, open }: {
  rows: SessionSummary[]; selected?: string; open: (row: SessionSummary) => void;
}) {
  const [all, showAll] = useState(false);
  const live = rows.filter(working);
  const recent = rows.filter(r => !working(r));
  const visible = [...live, ...recent.filter((r, i) => all || i < 5 || r.taskId === selected)];
  if (!visible.length) return null;
  return <nav aria-label={rows[0].owner + " tasks"} className="mb-2 ml-5 mt-1 space-y-0.5 border-l pl-2">
    {visible.map(row => {
      const folder = row.project.endsWith("/" + row.thread) ? "Personal" : row.project.split("/").pop() || "/";
      const attention = ["failed", "blocked", "approval"].includes(row.status);
      return <button key={row.taskId} type="button" onClick={() => open(row)}
        aria-current={row.taskId === selected ? "page" : undefined} title={row.project + " · " + row.title}
        className="grid w-full min-w-0 cursor-pointer grid-cols-[14px_minmax(0,1fr)] items-center gap-x-1.5 gap-y-0.5 rounded-md px-2 py-1.5 text-left hover:bg-sidebar-accent/60 aria-[current=page]:bg-sidebar-accent">
        {row.status === "running" ? <Pulse /> : attention ? <CircleAlert className="size-3.5 text-amber-500" /> :
          row.status === "completed" ? <Check className="size-3.5 text-emerald-600 dark:text-emerald-400" /> :
            row.status === "queued" ? <Clock3 className="size-3.5" /> : <CircleDashed className="size-3 text-muted-foreground" />}
        <span className="truncate text-[13px] font-medium">{row.title}</span>
        <span className="col-start-2 flex gap-1 text-[11px] text-muted-foreground">
          <span className="truncate">{folder}</span><span className={cn("shrink-0", row.status === "running" && "text-sky-700 dark:text-sky-400")}>· {row.control === "expired" && !working(row) ? "Paused" : labels[row.status]}</span>
        </span>
      </button>;
    })}
    {(all || visible.length < rows.length) && <Button variant="ghost" size="xs" onClick={() => showAll(!all)}>
      {all ? "Show fewer" : "Show all " + rows.length + " tasks"}
    </Button>}
  </nav>;
}

export function LiveStep({ turn, open }: { turn: Turn; open: () => void }) {
  const latest = (turn.trace && turn.activity.endsWith("Inspecting workspace") ? turn.trace : turn.activity).trim().split("\n").at(-1)?.replace(/^\d\d:\d\d:\d\d UTC\s+/, "");
  return <button className="flex w-full cursor-pointer items-center gap-3 rounded-lg border bg-muted/30 px-3 py-2.5 text-left text-xs hover:bg-muted" onClick={open}>
    <Pulse /><span className="min-w-0 flex-1 truncate" role="status">{latest || "Starting…"}</span>
    <Terminal className="size-3.5" /><span>View log</span>
  </button>;
}

// The native provider emits events over stdio. Never send input to the shell.
export function ConsoleLog({ turn, live }: { turn: Turn; live: boolean }) {
  const log = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  const content = turn.trace || turn.activity;
  useLayoutEffect(() => {
    if (follow.current && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [content]);
  if (!content && !live) return null;
  return <div className="min-w-0 overflow-hidden rounded-lg border bg-zinc-950 text-zinc-100">
    <div className="flex items-center gap-2 border-b border-white/10 px-3 py-2 text-xs text-zinc-300">
      <Terminal className="size-3.5" />{turn.trace ? "Codex log" : "Activity log"}
      <span className="ml-auto text-zinc-400">Read only</span>{live && <Pulse />}
    </div>
    <pre ref={log} onScroll={e => {
      const el = e.currentTarget;
      follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 28;
    }} className="max-h-[46dvh] overflow-auto p-3 font-mono text-xs leading-5 whitespace-pre-wrap wrap-anywhere" tabIndex={0}>
      {content || "Waiting for the first event…"}
    </pre>
  </div>;
}
