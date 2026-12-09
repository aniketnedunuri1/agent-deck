"use client";

import { ChevronRight, FilePenLine } from "lucide-react";
import type { ChatItem } from "@/lib/types";

type Group = "Inspection" | "Edit activity" | "Checks" | "Other actions";
type RecordEntry = { call: ChatItem; results: ChatItem[] };
type Finding = { title: string; records: RecordEntry[] };

function describe(call: ChatItem): { group: Group; title: string } {
  const name = call.name?.split("__").at(-1) ?? "Tool";
  const cmd = call.command ?? (["Bash", "shell", "exec_command"].includes(name) ? call.text : "");
  const checks = cmd.match(/(?:^|(?:&&|;)\s*|\n)\s*((?:npm|pnpm|yarn) (?:run )?(?:test|build|lint|typecheck)\b[^;&\n]*|(?:npx )?(?:tsc|eslint|pytest|vitest|jest)\b[^;&\n]*|(?:node|python3?) [^\s;&]*(?:check|test|verify)[^\s;&]*)/gm);
  if (checks?.length) return { group: "Checks", title: checks.map(c => c.replace(/^(?:&&|;)\s*/, "").trim()).join(" · ") };
  const patchFiles = [...call.text.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm)].map(m => m[1]);
  if (patchFiles.length) return { group: "Edit activity", title: patchFiles.join(", ") };
  if (/^(Edit|Write|MultiEdit|apply_patch)$/i.test(name)) return { group: "Edit activity", title: name + " · " + call.text.split("\n")[0] };
  if (/^(Read|Glob|Grep)$/i.test(name)) return { group: "Inspection", title: name + " · " + call.text.split("\n")[0] };
  if (cmd) {
    const lines = cmd.split("\n");
    const write = /(?:\.write_text\(|open\([^\n]*["']w["']\)|^cat\s*>|^sed -i)/m.test(cmd);
    if (write) {
      const paths = [...cmd.matchAll(/(?:\bp\s*=\s*['"]|^cat\s*>\s*)([^'"\s]+\.[\w-]+)/gm)].map(m => m[1]);
      return { group: "Edit activity", title: paths.length ? [...new Set(paths)].join(", ") : lines[0] };
    }
    return { group: /^(?:cat|rg|ls|head|tail|sed -n|git (?:diff|status|log))\b/.test(cmd.trim()) ? "Inspection" : "Other actions", title: lines.find(l => l.trim()) ?? name };
  }
  return { group: "Other actions", title: name };
}

function outcome(entry: RecordEntry) {
  const last = entry.results.at(-1);
  if (last?.toolError) return "Tool returned an error";
  if (last?.exitCode !== undefined) return last.exitCode === 0 ? "Command succeeded" : `Failed · exit ${last.exitCode}`;
  if (last?.processId !== undefined) return "Completion unrecorded";
  return last ? "Result recorded" : "No result recorded";
}

export function PromptSummary({ activity, results }: { activity: ChatItem[]; results: Map<string | undefined, ChatItem> }) {
  const groups = new Map<Group, Finding[]>();
  const processes = new Map<number, RecordEntry>();
  const messages = activity.filter(item => item.kind === "assistant");
  const message = messages.findLast(item => item.finalReply) ?? messages.at(-1);
  for (const call of activity) {
    if (call.kind !== "tool") continue;
    const result = call.callId ? results.get(call.callId) : undefined;
    const parent = call.processId !== undefined ? processes.get(call.processId) : undefined;
    if (parent && result) {
      parent.results.push(result);
      continue;
    }
    const entry = { call, results: result ? [result] : [] };
    if (result?.processId !== undefined) processes.set(result.processId, entry);
    const { group, title } = describe(call);
    const findings = groups.get(group) ?? [];
    const same = findings.find(f => f.title === title);
    if (same) same.records.push(entry);
    else findings.push({ title, records: [entry] });
    groups.set(group, findings);
  }
  return <section aria-label="Prompt summary" className="max-h-[53dvh] overflow-auto border-t px-6 py-4">
    {message && <details className="mb-4 rounded-md border px-3 py-2">
      <summary className="cursor-pointer text-sm"><span className="font-medium">{message.finalReply ? "Agent’s reported outcome" : "Latest agent message"}</span>
        <span className="mt-1 block line-clamp-3 text-muted-foreground">{message.text.split(/\n\s*\n/)[0]}</span></summary>
      <p className="mt-2 whitespace-pre-wrap break-words border-t pt-2 text-sm">{message.text}</p>
    </details>}
    {(["Edit activity", "Checks", "Inspection", "Other actions"] as const).map(group => {
      const findings = groups.get(group);
      if (!findings?.length) return null;
      const editing = group === "Edit activity";
      return <details key={group} open={editing || group === "Checks" || groups.size === 1} className="group/section mb-4">
        <summary className="flex cursor-pointer list-none items-center gap-2 py-1 text-sm font-medium [&::-webkit-details-marker]:hidden">
          <ChevronRight className="size-3.5 text-muted-foreground group-open/section:rotate-90" />
          {editing && <FilePenLine className="size-4 text-chart-2" />}
          {group}<span className="font-mono text-xs font-normal text-muted-foreground">{findings.length}</span>
        </summary>
        <div className={`mt-1 divide-y rounded-md border px-3 ${editing ? "border-l-2 border-l-chart-2 bg-chart-2/5" : ""}`}>{findings.map(finding => {
          const latest = finding.records.at(-1)!;
          const excerpt = latest.results.at(-1)?.outputPreview?.trim().split("\n").at(-1);
          const readableOutput = excerpt && excerpt.length <= 220 && !/^[{[<]/.test(excerpt);
          const title = group === "Checks" && readableOutput ? excerpt : finding.title;
          return <details key={finding.title} className="group/record py-2.5">
            <summary className="flex cursor-pointer list-none items-start gap-2 [&::-webkit-details-marker]:hidden">
              <ChevronRight className="mt-1 size-3.5 shrink-0 text-muted-foreground group-open/record:rotate-90" />
              <span className="min-w-0 flex-1">
                <span className="block break-words text-sm leading-snug">{title}</span>
                {title !== finding.title && <span className="mt-1 block break-all font-mono text-xs text-muted-foreground">{finding.title}</span>}
              </span>
              <span className="shrink-0 pt-0.5 text-right text-xs text-muted-foreground">{finding.records.length > 1 && <span className="block">{finding.records.length} calls · latest</span>}{outcome(latest)}</span>
            </summary>
            {finding.records.map((entry, i) => <div key={entry.call.callId ?? i} className="mt-3 space-y-1">
              <p className="text-xs font-medium">Recorded input · {entry.call.name}</p>
              <pre className="max-h-44 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-2 text-xs">{entry.call.command ?? entry.call.text}</pre>
              {entry.results.map((r, j) => <div key={j}><p className="text-xs font-medium">Recorded result</p>
                <pre className="max-h-44 overflow-auto whitespace-pre-wrap break-words p-2 text-xs">{r.text || "Empty result"}</pre></div>)}
            </div>)}
          </details>;
        })}</div>
      </details>;
    })}
    {!groups.has("Checks") && <p className="text-xs text-muted-foreground">{activity.length ? "No verification command identified in this trace." : "No activity recorded after this prompt yet."}</p>}
  </section>;
}
