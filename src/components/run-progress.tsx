import { useEffect, useState } from "react";
import { Check, ChevronRight, CircleAlert, Clock3, LoaderCircle } from "lucide-react";
import type { Turn } from "@/lib/residents";

export function runSummary(turn: Turn) {
  const p = turn.progress;
  if (!p) return;
  const running = p.checks?.filter(c => c.state === "running").map(c => c.label);
  if (turn.status === "running" && running?.length) return "Running " + running.join(" · ");
  if (p.note) return p.note;
  const last = p.checks?.at(-1);
  if (last) return last.label + " " + (last.state === "running" ? "ended without a result" : last.state);
  if (p.files?.length) return "Workspace changes include " + p.files.slice(0, 2).map(f => f.name).join(" and ");
}

export function RunClock({ turn }: { turn: Turn }) {
  const [now, setNow] = useState<number>();
  useEffect(() => {
    if (turn.status !== "running" || turn.queueMs == null) return;
    const tick = () => setNow(Date.now());
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [turn.status, turn.queueMs]);
  if (now == null || turn.queueMs == null || turn.status !== "running") return null;
  const elapsed = Math.max(0, Math.floor((now - turn.createdAt - turn.queueMs) / 1000));
  const minutes = Math.floor(elapsed / 60);
  const seconds = String(elapsed % 60).padStart(2, "0");
  return <span className="inline-flex shrink-0 items-center gap-1 text-xs tabular-nums"
    title="Approximate time since the worker picked up this run">
    <Clock3 className="size-3.5" />{minutes}:{seconds} elapsed
  </span>;
}

export function RunProgress({ turn, live }: { turn: Turn; live: boolean }) {
  const p = turn.progress;
  if (!p) return null;
  return <div className="max-h-[36dvh] space-y-2 overflow-y-auto border-b border-white/10 bg-white/[.035] px-3 py-2 text-xs">
    {p.note && <p className="wrap-anywhere text-sm leading-5">{p.note}</p>}
    {!!p.checks?.length && <div className="flex flex-wrap gap-1.5" aria-label="Validation">
      {p.checks.map(c => {
        const state = !live && c.state === "running" ? "ended" : c.state;
        const Icon = state === "passed" ? Check : state === "running" ? LoaderCircle : CircleAlert;
        const color = {passed:"text-emerald-300",failed:"text-rose-300",running:"text-sky-300",ended:"text-zinc-400"}[state];
        return <span key={c.label} className={"inline-flex flex-wrap items-center gap-1 rounded-md border border-current/20 px-2 py-1 " + color}>
          <Icon className={"size-3.5 " + (state === "running" ? "motion-safe:animate-spin" : "")} />
          {c.label} · {state === "ended" ? "no result" : state}
          {c.pass != null && <span>{c.pass} passed</span>}
          {c.fail != null && <span>{c.fail} failed</span>}
          {!!c.skipped && <span>{c.skipped} skipped</span>}
        </span>;
      })}
    </div>}
    {p.files && <details className="group/files">
      <summary className="flex cursor-pointer list-none items-center gap-1 font-medium text-zinc-200">
        <ChevronRight className="size-4 group-open/files:rotate-90" />{p.total} changed {p.total === 1 ? "source file" : "source files"}
      </summary>
      <p className="my-2 text-zinc-400">Compared with HEAD at the last check. Includes earlier edits. Previews are filtered and may be partial.</p>
      {p.files.map(f => <details key={f.name} className="group/file border-t border-white/10">
        <summary className="flex cursor-pointer list-none items-center gap-1 py-1.5 font-mono">
          <ChevronRight className="size-3 shrink-0 group-open/file:rotate-90" />
          <span className="min-w-0 flex-1 wrap-anywhere">{f.name}</span>
          {f.fresh ? "New" : <><span className="text-emerald-300">+{f.add}</span> <span className="text-rose-300">−{f.del}</span></>}
        </summary>
        {f.patch ? <pre className="overflow-auto rounded bg-black/40 p-2">{f.patch.split("\n").map((line,i) =>
          <span className={"block " + (line.startsWith("+") ? "text-emerald-300" : "text-rose-300")} key={i}>{line}</span>)}</pre> :
          <p className="pb-2 text-zinc-400">Preview unavailable. Review the file in the workspace.</p>}
      </details>)}
      {p.total != null && p.total > p.files.length && <p>Showing the first {p.files.length} files.</p>}
    </details>}
  </div>;
}
