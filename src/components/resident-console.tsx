import { useLayoutEffect, useRef } from "react";
import { RunClock, RunProgress, runSummary } from "./run-progress";
import { Terminal } from "lucide-react";
import type { Turn } from "@/lib/residents";

export function Pulse() {
  return <span aria-hidden className="relative inline-flex size-2 shrink-0 rounded-full bg-primary">
    <span className="absolute inset-0 rounded-full bg-primary opacity-60 motion-safe:animate-ping" />
  </span>;
}

export function LiveStep({ turn, open }: { turn: Turn; open: () => void }) {
  const latest = (turn.trace || turn.activity).trim().split("\n").at(-1)?.replace(/^\d\d:\d\d:\d\d UTC\s+/, "");
  const update = runSummary(turn) || turn.trace?.split("\n").findLast(line => line.includes(" UTC  Codex  "))?.split(" UTC  Codex  ")[1];
  return <button aria-label="View log" className="flex w-full flex-wrap cursor-pointer items-center gap-3 rounded-lg bg-muted/70 px-3 py-2.5 text-left text-xs hover:bg-muted" onClick={open}>
    <Pulse /><span className="min-w-0 flex-1" role="status">
      {update && <span className="block wrap-anywhere">{update}</span>}
      {(!update || latest !== "Codex  " + update) && <span className="block truncate">{latest || "Starting…"}</span>}
    </span>
    <RunClock turn={turn} /><Terminal className="size-3.5" /><span>View log</span>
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
  if (!content && !live && !turn.progress) return null;
  return <div className="min-w-0 overflow-hidden rounded-xl bg-zinc-950 text-zinc-100">
    <div className="flex flex-wrap items-center gap-2 border-b border-white/10 px-3 py-2.5 text-xs font-medium text-zinc-300">
      <Terminal className="size-3.5" />{turn.trace ? "Codex log" : "Activity log"}
      <span className="ml-auto text-zinc-400">{turn.permissions?.files === "write" ? "Edits enabled" : "Read-only run"}</span>
      {live && <RunClock turn={turn} />}{live && <Pulse />}
    </div>
    <RunProgress turn={turn} live={live} />
    <pre ref={log} onScroll={e => {
      const el = e.currentTarget;
      follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 28;
    }} className="max-h-[32dvh] overflow-auto p-3 font-mono text-xs leading-5 whitespace-pre-wrap wrap-anywhere" tabIndex={0}>
      {content || "Waiting for the first event…"}
    </pre>
  </div>;
}
