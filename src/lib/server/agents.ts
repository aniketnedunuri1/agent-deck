import "server-only";
import { turnSignal } from "./turn-signal";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { exists, jsonLines, readHead, readTail, run } from "./sh";
import { listTerminals, matchTerminals } from "./ghostty";
import { getLinks } from "./links";
import { AGENTS, type AgentId, type GraphAgent, type Session, type SessionStatus } from "../types";

const HOME = os.homedir();
const CLAUDE_DIR = path.join(HOME, ".claude");
const CODEX_DIR = path.join(HOME, ".codex");

/* ------------------------------------------------------------------ */
/* Processes                                                            */
/* ------------------------------------------------------------------ */

type Proc = {
  pid: number;
  ppid: number;
  tty: string;
  stat: string;
  cpu: number;
  startedAt: number;
  command: string;
  agent: AgentId;
  cwd?: string;
  launchId?: string;
};

function etimeToSeconds(e: string) {
  // [[dd-]hh:]mm:ss
  let days = 0;
  let rest = e;
  if (e.includes("-")) {
    const [d, r] = e.split("-");
    days = Number(d);
    rest = r;
  }
  const parts = rest.split(":").map(Number);
  while (parts.length < 3) parts.unshift(0);
  return days * 86400 + parts[0] * 3600 + parts[1] * 60 + parts[2];
}

function detectAgent(command: string): AgentId | null {
  const tokens = command.split(/\s+/);
  const base = (t?: string) => (t ? path.basename(t) : "");
  let bin = base(tokens[0]);
  let args = tokens.slice(1);
  if (["node", "bun", "deno", "python", "python3"].includes(bin) && tokens[1]) {
    bin = base(tokens[1]);
    args = tokens.slice(2);
  }
  // Background helpers, not interactive agents.
  if (args.some((a) => ["app-server", "mcp", "mcp-server", "daemon", "--print", "-p"].includes(a))) return null;
  for (const a of AGENTS) {
    if (a.bins.includes(bin)) return a.id;
  }
  return null;
}

async function scanProcesses(): Promise<Proc[]> {
  const out = await run("/bin/ps", ["-axo", "pid=,ppid=,tty=,stat=,pcpu=,etime=,command="]);
  const now = Date.now();
  const all: Proc[] = [];
  const byPid = new Map<number, { ppid: number; agent: AgentId | null }>();
  for (const line of out.split("\n")) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+([\d.]+)\s+(\S+)\s+(.*)$/);
    if (!m) continue;
    const [, pid, ppid, tty, stat, cpu, etime, command] = m;
    const agent = tty === "??" ? null : detectAgent(command);
    byPid.set(Number(pid), { ppid: Number(ppid), agent });
    if (!agent) continue;
    all.push({
      pid: Number(pid),
      ppid: Number(ppid),
      tty,
      stat,
      cpu: Number(cpu),
      startedAt: now - etimeToSeconds(etime) * 1000,
      command,
      agent,
    });
  }
  // Drop processes whose ancestor is the same agent (shim children, sub-processes).
  const procs = all.filter((p) => {
    let cur = byPid.get(p.ppid);
    let guard = 0;
    let ppid = p.ppid;
    while (cur && guard++ < 20) {
      if (cur.agent === p.agent) return false;
      ppid = cur.ppid;
      cur = byPid.get(ppid);
    }
    return true;
  });
  // When a wrapper (e.g. node shim) and the real binary both matched, we kept the wrapper;
  // take CPU / suspended state from the child, which is the one doing the work.
  for (const p of procs) {
    const child = all.find((c) => c.ppid === p.pid && c.agent === p.agent);
    if (child) {
      p.cpu = Math.max(p.cpu, child.cpu);
      if (child.stat.includes("T")) p.stat = child.stat;
    }
  }
  if (procs.length) {
    const lsof = await run("/usr/sbin/lsof", ["-a", "-d", "cwd", "-Fpn", "-p", procs.map((p) => p.pid).join(",")]);
    let cur: number | null = null;
    const cwd = new Map<number, string>();
    for (const l of lsof.split("\n")) {
      if (l.startsWith("p")) cur = Number(l.slice(1));
      else if (l.startsWith("n") && cur !== null) cwd.set(cur, l.slice(1));
    }
    for (const p of procs) p.cwd = cwd.get(p.pid);
    // Tabs opened by Agent Deck tag their environment; agents inherit it.
    const env = await run("/bin/ps", ["-E", "-ww", "-o", "pid=,command=", "-p", procs.map((p) => p.pid).join(",")]);
    for (const line of env.split("\n")) {
      const m = line.match(/^\s*(\d+)\s.*\bAGENT_DECK_LAUNCH=([\w-]+)/);
      const p = m && procs.find((x) => x.pid === Number(m[1]));
      if (p) p.launchId = m![2];
    }
  }
  return procs;
}

/* ------------------------------------------------------------------ */
/* Transcript summaries (cached by mtime+size)                          */
/* ------------------------------------------------------------------ */

type Summary = Pick<Session, "attention" | "finishedAt"> & {
  sessionId: string;
  cwd?: string;
  title?: string;
  firstPrompt?: string;
  lastMessage?: string;
  lastRole?: "user" | "assistant";
  startedAt?: number;
  turnState?: "running" | "idle" | "aborted";
  model?: string;
  subagent?: boolean;
  parentThread?: string;
  nickname?: string;
  role?: string;
};

const summaryCache = new Map<string, { key: string; summary: Summary }>();

export function codexChildTranscript(id: string) {
  for (const [file, { summary }] of summaryCache) {
    if (summary.parentThread && summary.sessionId === id) return file;
  }
}

async function cached(file: string, fn: () => Promise<Summary>) {
  const st = await fs.stat(file);
  const key = `${st.mtimeMs}:${st.size}`;
  const hit = summaryCache.get(file);
  if (hit && hit.key === key) return { summary: hit.summary, mtime: st.mtimeMs };
  const summary = await fn();
  summaryCache.set(file, { key, summary });
  return { summary, mtime: st.mtimeMs };
}

/** One-line plain-text preview: drop markdown links, emphasis and code ticks. */
const clip = (s: string, n = 220) => {
  const t = s
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|__|`/g, "")
    .replace(/^\s*[#>]+\s*/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
};

function claudeText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter((b) => b?.type === "text" && typeof b.text === "string")
      .map((b) => b.text)
      .join("\n");
  }
  return "";
}

const isClaudeNoise = (t: string) =>
  !t.trim() ||
  t.startsWith("<command-") ||
  t.startsWith("<local-command") ||
  t.startsWith("<system-reminder") ||
  t.startsWith("Base directory for this skill") ||
  t.startsWith("[Request interrupted") ||
  t.startsWith("Caveat:");

async function summarizeClaude(file: string): Promise<Summary> {
  const sessionId = path.basename(file, ".jsonl");
  const head = jsonLines(await readHead(file, 256 * 1024));
  const tail = jsonLines(await readTail(file, 512 * 1024));
  const s: Summary = { sessionId, ...turnSignal("claude", tail) };
  for (const e of head) {
    if (!s.cwd && e.cwd) s.cwd = e.cwd;
    if (!s.startedAt && e.timestamp) s.startedAt = Date.parse(e.timestamp);
    if (!s.firstPrompt && e.type === "user" && !e.isMeta) {
      const t = claudeText(e.message?.content);
      if (!isClaudeNoise(t)) s.firstPrompt = clip(t, 140);
    }
  }
  for (const e of [...head, ...tail]) {
    if (e.type === "custom-title" && e.customTitle) s.title = e.customTitle;
    else if (e.type === "ai-title" && e.aiTitle && !s.title?.startsWith("§")) s.title = e.aiTitle;
    else if (e.type === "summary" && e.summary && !s.title) s.title = e.summary;
  }
  for (let i = tail.length - 1; i >= 0; i--) {
    const e = tail[i];
    if (e.isSidechain) continue;
    if (e.type === "assistant") {
      const t = claudeText(e.message?.content);
      if (!s.model && e.message?.model) s.model = e.message.model;
      if (t.trim()) {
        s.lastMessage = clip(t);
        s.lastRole = "assistant";
        break;
      }
    } else if (e.type === "user" && !e.isMeta) {
      const t = claudeText(e.message?.content);
      if (!isClaudeNoise(t)) {
        s.lastMessage = clip(t);
        s.lastRole = "user";
        break;
      }
    }
  }
  if (!s.cwd) for (const e of tail) if (e.cwd) s.cwd = e.cwd;
  return s;
}

function codexMessageText(p: any): string {
  return (p?.content ?? [])
    .filter((c: any) => typeof c?.text === "string")
    .map((c: any) => c.text)
    .join("\n");
}

const isCodexNoise = (t: string) =>
  !t.trim() ||
  t.startsWith("<environment_context") ||
  t.startsWith("<user_instructions") ||
  t.startsWith("<permissions") ||
  t.startsWith("# AGENTS.md") ||
  t.startsWith("<turn_aborted") ||
  t.startsWith("<");

async function summarizeCodex(file: string): Promise<Summary> {
  // session_meta is the first line; base_instructions make it long, so read generously.
  const headText = await readHead(file, 1024 * 1024);
  const head = jsonLines(headText);
  const tail = jsonLines(await readTail(file, 512 * 1024));
  const meta = head.find((e) => e.type === "session_meta")?.payload ?? {};
  const spawn = meta.source?.subagent?.thread_spawn;
  const s: Summary = {
    ...turnSignal("codex", tail),
    parentThread: spawn?.parent_thread_id ?? (meta.source?.subagent ? meta.parent_thread_id : undefined),
    nickname: meta.agent_nickname ?? spawn?.agent_nickname,
    role: meta.agent_role ?? spawn?.agent_role ?? spawn?.agent_path?.split("/").pop(),
    sessionId: meta.id ?? meta.session_id ?? path.basename(file).replace(/^rollout-[\dT-]+-/, "").replace(/\.jsonl$/, ""),
    cwd: meta.cwd,
    startedAt: meta.timestamp ? Date.parse(meta.timestamp) : undefined,
    subagent: !!(meta.thread_source && meta.thread_source !== "user") || !!meta.source?.subagent,
  };
  for (const e of head) {
    const p = e.payload;
    if (e.type === "response_item" && p?.type === "message" && p.role === "user") {
      const t = codexMessageText(p);
      if (!isCodexNoise(t)) {
        s.firstPrompt = clip(t, 140);
        break;
      }
    }
  }
  for (let i = tail.length - 1; i >= 0; i--) {
    const e = tail[i];
    const p = e.payload;
    if (!s.turnState && e.type === "event_msg") {
      if (p?.type === "task_started") s.turnState = "running";
      else if (p?.type === "task_complete") s.turnState = "idle";
      else if (p?.type === "turn_aborted") s.turnState = "aborted";
    }
    if (!s.model && e.type === "turn_context" && p?.model) s.model = p.model;
    if (!s.lastMessage && e.type === "response_item" && p?.type === "message" && (p.role === "assistant" || p.role === "user")) {
      const t = codexMessageText(p);
      if (!isCodexNoise(t)) {
        s.lastMessage = clip(t);
        s.lastRole = p.role;
      }
    }
    if (s.turnState && s.lastMessage && s.model) break;
  }
  return s;
}

/* ------------------------------------------------------------------ */
/* Claude Code                                                          */
/* ------------------------------------------------------------------ */

async function listDir(dir: string) {
  try {
    return await fs.readdir(dir);
  } catch {
    return [];
  }
}

async function findClaudeTranscript(sessionId: string, cwd?: string) {
  const projects = path.join(CLAUDE_DIR, "projects");
  if (cwd) {
    const guess = path.join(projects, cwd.replace(/[^a-zA-Z0-9]/g, "-"), `${sessionId}.jsonl`);
    if (await exists(guess)) return guess;
  }
  for (const d of await listDir(projects)) {
    const f = path.join(projects, d, `${sessionId}.jsonl`);
    if (await exists(f)) return f;
  }
  return undefined;
}

async function claudeSessions(procs: Proc[], sinceMs: number): Promise<Session[]> {
  const live = new Map<number, any>();
  const sessDir = path.join(CLAUDE_DIR, "sessions");
  for (const f of await listDir(sessDir)) {
    if (!/^\d+\.json$/.test(f)) continue;
    try {
      const j = JSON.parse(await fs.readFile(path.join(sessDir, f), "utf8"));
      live.set(Number(j.pid), j);
    } catch {}
  }

  const out: Session[] = [];
  const seen = new Set<string>();
  const claudeProcs = procs.filter((p) => p.agent === "claude");
  // Sessions that Claude itself has tied to a running pid; never lend these to another process.
  for (const p of claudeProcs) {
    const sid = live.get(p.pid)?.sessionId;
    if (sid) seen.add(sid);
  }
  for (const p of claudeProcs) {
    const info = live.get(p.pid);
    let transcript: string | undefined;
    let sessionId: string | undefined = info?.sessionId;
    const cwd = info?.cwd ?? p.cwd;
    if (sessionId) transcript = await findClaudeTranscript(sessionId, cwd);
    // Only guess from recent files when Claude hasn't told us the session id. A known id with
    // no file yet just means the session hasn't logged its first message.
    if (!transcript && !sessionId && cwd) {
      // Fallback: newest transcript in this project modified since the process started.
      const dir = path.join(CLAUDE_DIR, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
      let best: { f: string; m: number } | undefined;
      for (const f of await listDir(dir)) {
        if (!f.endsWith(".jsonl")) continue;
        const st = await fs.stat(path.join(dir, f)).catch(() => null);
        if (st && st.mtimeMs >= p.startedAt - 5000 && (!best || st.mtimeMs > best.m) && !seen.has(f.slice(0, -6)))
          best = { f: path.join(dir, f), m: st.mtimeMs };
      }
      transcript = best?.f;
      sessionId = sessionId ?? (best ? path.basename(best.f, ".jsonl") : undefined);
    }
    const sum = transcript ? await cached(transcript, () => summarizeClaude(transcript!)) : undefined;
    let status: SessionStatus = info?.status === "busy" ? "running" : "waiting";
    if (!info && sum && Date.now() - sum.mtime < 15_000) status = "running";
    if (p.stat.includes("T")) status = "stopped";
    const id = sessionId ?? `pid-${p.pid}`;
    seen.add(id);
    out.push({
      key: `claude:${id}`,
      agent: "claude",
      sessionId: sessionId,
      title: sum?.summary.title ?? info?.name ?? sum?.summary.firstPrompt ?? "New session",
      firstPrompt: sum?.summary.firstPrompt,
      cwd,
      pid: p.pid,
      tty: p.tty,
      status,
      startedAt: info?.startedAt ?? p.startedAt,
      updatedAt: Math.max(info?.statusUpdatedAt ?? 0, sum?.mtime ?? 0) || p.startedAt,
      lastMessage: sum?.summary.lastMessage,
      lastRole: sum?.summary.lastRole,
      finishedAt: sum?.summary.finishedAt,
      attention: ["waiting_for_permission", "waiting_for_input", "needs_input"].includes(info?.status)
        ? "input" : info?.status === "error" ? "error" : sum?.summary.attention,
      model: sum?.summary.model,
      transcript,
      live: true,
      launchId: p.launchId,
    });
  }

  // Exited sessions in the lookback window.
  const projects = path.join(CLAUDE_DIR, "projects");
  for (const d of await listDir(projects)) {
    const dir = path.join(projects, d);
    for (const f of await listDir(dir)) {
      if (!f.endsWith(".jsonl")) continue;
      const sid = f.slice(0, -6);
      if (seen.has(sid)) continue;
      const file = path.join(dir, f);
      const st = await fs.stat(file).catch(() => null);
      if (!st || st.mtimeMs < sinceMs || st.size < 2000) continue;
      const { summary, mtime } = await cached(file, () => summarizeClaude(file));
      if (!summary.firstPrompt && !summary.lastMessage) continue;
      seen.add(sid);
      out.push({
        key: `claude:${sid}`,
        agent: "claude",
        sessionId: sid,
        title: summary.title ?? summary.firstPrompt ?? sid.slice(0, 8),
        firstPrompt: summary.firstPrompt,
        cwd: summary.cwd,
        status: "completed",
        startedAt: summary.startedAt ?? st.birthtimeMs,
        updatedAt: mtime,
        lastMessage: summary.lastMessage,
        lastRole: summary.lastRole,
        finishedAt: summary.finishedAt,
        model: summary.model,
        transcript: file,
        live: false,
      });
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Codex                                                                */
/* ------------------------------------------------------------------ */

let threadNames: { key: string; map: Map<string, string> } | undefined;
async function codexThreadNames() {
  const f = path.join(CODEX_DIR, "session_index.jsonl");
  const st = await fs.stat(f).catch(() => null);
  if (!st) return new Map<string, string>();
  const key = `${st.mtimeMs}:${st.size}`;
  if (threadNames?.key === key) return threadNames.map;
  const map = new Map<string, string>();
  for (const e of jsonLines(await fs.readFile(f, "utf8"))) if (e.id && e.thread_name) map.set(e.id, e.thread_name);
  threadNames = { key, map };
  return map;
}

async function codexRollouts(sinceMs: number) {
  const root = path.join(CODEX_DIR, "sessions");
  const files: { file: string; mtime: number }[] = [];
  for (const y of await listDir(root)) {
    for (const m of await listDir(path.join(root, y))) {
      for (const d of await listDir(path.join(root, y, m))) {
        const dir = path.join(root, y, m, d);
        // Rollouts are filed by start date but keep growing, so filter on mtime.
        for (const f of await listDir(dir)) {
          if (!f.endsWith(".jsonl")) continue;
          const file = path.join(dir, f);
          const st = await fs.stat(file).catch(() => null);
          if (st && st.mtimeMs >= sinceMs) files.push({ file, mtime: st.mtimeMs });
        }
      }
    }
  }
  return files;
}

async function codexSessions(procs: Proc[], sinceMs: number): Promise<Session[]> {
  const live = procs.filter((p) => p.agent === "codex");
  const earliest = Math.min(sinceMs, ...live.map((p) => p.startedAt));
  const rollouts = await codexRollouts(earliest);
  const names = await codexThreadNames();
  const items = await Promise.all(
    rollouts.map(async (r) => ({ ...r, ...(await cached(r.file, () => summarizeCodex(r.file))) })),
  );

  // Assign rollouts to live processes: same cwd, active since the process started.
  const assigned = new Map<number, (typeof items)[number]>();
  const used = new Set<string>();
  for (const p of [...live].sort((a, b) => b.startedAt - a.startedAt)) {
    const cands = items.filter((i) => !used.has(i.file) && !i.summary.subagent && i.summary.cwd === p.cwd && i.mtime >= p.startedAt - 5000);
    // Prefer a session that started right after this process did; else the most recently active (resumed).
    const fresh = cands
      .filter((i) => i.summary.startedAt && i.summary.startedAt >= p.startedAt - 5000)
      .sort((a, b) => a.summary.startedAt! - b.summary.startedAt!);
    const pick = fresh[0] ?? cands.sort((a, b) => b.mtime - a.mtime)[0];
    if (pick) {
      assigned.set(p.pid, pick);
      used.add(pick.file);
    }
  }

  const out: Session[] = [];
  for (const p of live) {
    const r = assigned.get(p.pid);
    const s = r?.summary;
    let status: SessionStatus = "waiting";
    if (s?.attention !== "error" && (s?.turnState === "running" || (!s?.turnState && r && Date.now() - r.mtime < 10_000))) status = "running";
    if (p.stat.includes("T")) status = "stopped";
    const id = s?.sessionId ?? `pid-${p.pid}`;
    out.push({
      key: `codex:${id}`,
      agent: "codex",
      sessionId: s?.sessionId,
      title: (s && names.get(s.sessionId)) ?? s?.firstPrompt ?? "New session",
      firstPrompt: s?.firstPrompt,
      cwd: p.cwd ?? s?.cwd,
      pid: p.pid,
      tty: p.tty,
      status,
      startedAt: p.startedAt,
      updatedAt: r?.mtime ?? p.startedAt,
      lastMessage: s?.lastMessage,
      lastRole: s?.lastRole,
      attention: s?.attention,
      finishedAt: s?.finishedAt,
      model: s?.model,
      transcript: r?.file,
      live: true,
      launchId: p.launchId,
      note: s?.turnState === "aborted" ? "Last turn interrupted" : undefined,
    });
  }
  for (const r of items) {
    if (used.has(r.file) || r.mtime < sinceMs) continue;
    const s = r.summary;
    if (s.subagent) continue;
    if (!s.firstPrompt && !s.lastMessage) continue;
    out.push({
      key: `codex:${s.sessionId}`,
      agent: "codex",
      sessionId: s.sessionId,
      title: names.get(s.sessionId) ?? s.firstPrompt ?? s.sessionId.slice(0, 8),
      firstPrompt: s.firstPrompt,
      cwd: s.cwd,
      status: "completed",
      startedAt: s.startedAt ?? r.mtime,
      updatedAt: r.mtime,
      lastMessage: s.lastMessage,
      lastRole: s.lastRole,
      finishedAt: s.finishedAt,
      model: s.model,
      transcript: r.file,
      live: false,
    });
  }
  const children = new Map<string, Summary[]>();
  for (const { summary } of items) {
    if (!summary.parentThread) continue;
    const siblings = children.get(summary.parentThread) ?? [];
    siblings.push(summary);
    children.set(summary.parentThread, siblings);
  }
  for (const session of out) {
    if (!session.sessionId) continue;
    const nodes: GraphAgent[] = [];
    const seen = new Set([session.sessionId]);
    function collect(parent: string) {
      const group = children.get(parent) ?? [];
      group.sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0));
      for (const child of group) {
        if (seen.has(child.sessionId)) continue;
        seen.add(child.sessionId);
        nodes.push({
          id: child.sessionId, parent,
          name: child.nickname ?? child.role ?? child.sessionId.slice(0, 8),
          role: child.role,
          status: child.turnState === "idle" ? "completed" : child.turnState === "aborted" ? "stopped"
            : child.turnState === "running" && session.live ? "running" : "unknown",
        });
        collect(child.sessionId);
      }
    }
    collect(session.sessionId);
    session.subagents = nodes;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Everything else (process-only)                                      */
/* ------------------------------------------------------------------ */

function otherSessions(procs: Proc[]): Session[] {
  return procs
    .filter((p) => p.agent !== "claude" && p.agent !== "codex")
    .map((p) => {
      let status: SessionStatus = p.cpu > 3 ? "running" : "waiting";
      if (p.stat.includes("T")) status = "stopped";
      const label = AGENTS.find((a) => a.id === p.agent)!.label;
      return {
        key: `${p.agent}:pid-${p.pid}`,
        agent: p.agent,
        title: `${label} in ${p.cwd ? path.basename(p.cwd) : p.tty}`,
        cwd: p.cwd,
        pid: p.pid,
        tty: p.tty,
        status,
        startedAt: p.startedAt,
        updatedAt: p.startedAt,
        live: true,
        launchId: p.launchId,
        note: "No transcript available for this agent — open the terminal to see it.",
      };
    });
}

/* ------------------------------------------------------------------ */

export async function scanSessions(opts: { days?: number } = {}) {
  const sinceMs = Date.now() - (opts.days ?? 2) * 86400_000;
  const [procs, terminals] = await Promise.all([scanProcesses(), listTerminals()]);
  const [claude, codex] = await Promise.all([claudeSessions(procs, sinceMs), codexSessions(procs, sinceMs)]);
  const sessions = [...claude, ...codex, ...otherSessions(procs)];
  matchTerminals(sessions, terminals.list, await getLinks());
  const order: Record<SessionStatus, number> = { running: 0, waiting: 1, stopped: 2, completed: 3 };
  sessions.sort((a, b) => order[a.status] - order[b.status] || b.updatedAt - a.updatedAt);
  return { sessions, ghostty: terminals.status, scannedAt: Date.now() };
}

export function homeRelative(p?: string) {
  return p?.startsWith(HOME) ? "~" + p.slice(HOME.length) : p;
}
