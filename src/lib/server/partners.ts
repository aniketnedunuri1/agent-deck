import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentId, Session } from "../types";
import { rewardKeys, type Partner, type Reward } from "../progression";
import { run } from "./sh";

const store = path.join(os.homedir(), "Library", "Application Support", "Agent Deck", "companions-v1");
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const roots = new Map<string, { at: number; root: string }>();

async function rootFor(cwd: string) {
  const cached = roots.get(cwd);
  if (cached && Date.now() - cached.at < 60000) return cached.root;
  const folder = await fs.realpath(cwd).catch(() => path.resolve(cwd));
  const git = (await run("git", ["-C", folder, "rev-parse", "--git-common-dir", "--show-toplevel"], {timeout: 2000})).trimEnd();
  const [common, top] = git.split("\n");
  // Linked worktrees share the primary checkout. A submodule has its own top level.
  const root = top && path.isAbsolute(top) ? (path.basename(common) === ".git" ? path.dirname(path.resolve(folder, common)) : top) : folder;
  roots.set(cwd, { at: Date.now(), root });
  return root;
}

type Identity = Pick<Partner, "id" | "agent" | "project">;
async function identity(cwd: string, agent: AgentId): Promise<Identity> {
  const root = await rootFor(cwd);
  return { id: hash(agent + "\0" + root), project: root, agent };
}

type Log = {
  offset: number;
  inode: number;
  modified: number;
  turns: Record<string, number>;
  context?: number;
};
const files = new Map<string, Log>();
async function read<T>(file: string): Promise<T | undefined> {
  try { return JSON.parse(await fs.readFile(file, "utf8")); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
}

async function save(file: string, data: unknown) {
  const temp = file + "." + randomUUID();
  await fs.writeFile(temp, JSON.stringify(data), { mode: 0o600 });
  await fs.rename(temp, file);
}

function record(log: Log, agent: AgentId, line: string) {
  if (!line.includes('"task_complete"') && !line.includes('"token_count"') && !line.includes('"end_turn"')) return;
  let e;
  try { e = JSON.parse(line); } catch { return; }
  const p = e?.payload;
  if (agent === "codex" && e?.type === "event_msg" && p?.type === "token_count") {
    const used = p.info?.last_token_usage?.total_tokens;
    const size = p.info?.model_context_window;
    if (Number.isFinite(used) && used >= 0 && size > 0)
      log.context = Math.max(0, Math.round(100 * (1 - used / size)));
    return;
  }
  const codex = agent === "codex" && e?.type === "event_msg" && p?.type === "task_complete";
  const claude = agent === "claude" && e?.type === "assistant" && !e.isSidechain &&
    !e.isApiErrorMessage && e.message?.stop_reason === "end_turn";
  if (!codex && !claude) return;
  const key = codex ? p.turn_id : e.message.id || e.uuid;
  const hour = new Date(e.timestamp).getHours();
  const fast = codex && p.duration_ms > 0 && p.duration_ms <= 60000;
  log.turns[hash(key || line).slice(0, 32)] = Number(fast) + (hour >= 22 || hour < 5 ? 2 : 0);
}

// Read only newly appended, complete JSONL records. Keep earned turns across log compaction.
async function updateLog(s: Session, dir: string) {
  if (!s.transcript || !s.sessionId || (s.agent !== "claude" && s.agent !== "codex")) return;
  const file = path.join(dir, hash(s.sessionId) + ".json");
  const prev = files.get(file) ?? await read<Log>(file);
  const st = await fs.stat(s.transcript);
  if (prev && prev.inode === st.ino && prev.modified === st.mtimeMs && prev.offset === st.size) {
    files.set(file, prev);
    return prev.context;
  }
  const append = prev && prev.inode === st.ino && st.size > prev.offset;
  const log: Log = { offset: append ? prev.offset : 0, inode: st.ino, modified: st.mtimeMs,
    turns: { ...prev?.turns }, context: append ? prev.context : undefined };
  const handle = await fs.open(s.transcript, "r");
  try {
    let carry = Buffer.alloc(0);
    const buffer = Buffer.alloc(256 * 1024);
    let cursor = log.offset;
    while (cursor < st.size) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, st.size - cursor), cursor);
      if (!bytesRead) break;
      cursor += bytesRead;
      const chunk = Buffer.concat([carry, buffer.subarray(0, bytesRead)]);
      let start = 0;
      for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, start)) {
        record(log, s.agent, chunk.toString("utf8", start, end));
        start = end + 1;
      }
      carry = chunk.subarray(start);
      log.offset = cursor - carry.length;
    }
  } finally { await handle.close(); }
  await save(file, log);
  files.set(file, log);
  return log.context;
}

async function profile(info: Identity): Promise<Partner> {
  const dir = path.join(store, info.id);
  const names = await fs.readdir(dir).catch(() => []);
  const turns: Record<string, number> = {};
  const bonuses: Partner["bonuses"] = {};
  for (const name of names) {
    if (/^[a-f0-9]{64}\.json$/.test(name)) {
      const file = path.join(dir, name);
      const log = files.get(file) ?? await read<Log>(file);
      if (log) Object.assign(turns, log.turns);
    } else {
      const kind = rewardKeys.find(k => name.startsWith(k + "-"));
      if (kind) bonuses[kind] = (bonuses[kind] ?? 0) + 1;
    }
  }
  const flags = Object.values(turns);
  return { ...info, turns: flags.length, fast: flags.filter(n => n & 1).length, night: flags.filter(n => n & 2).length, bonuses };
}

export async function cloudPartner(cwd: string, agent: AgentId) {
  const p = await profile(await identity(cwd, agent));
  return { ...p, project: path.basename(p.project) };
}

export async function confirmReward(id: string, kind: Reward, ref: string) {
  if (!/^[a-f0-9]{64}$/.test(id) || !rewardKeys.includes(kind) || !ref.trim() || ref.length > 200) return false;
  const dir = path.join(store, id);
  if (!await read<Identity>(path.join(dir, "profile.json"))) return false;
  // Exclusive creation makes a repeated confirmation harmless, even across app windows.
  await fs.writeFile(path.join(dir, kind + "-" + hash(ref.trim().toLowerCase())), "", { flag: "wx", mode: 0o600 });
  return true;
}

async function sync(sessions: Session[]) {
  await fs.mkdir(store, { recursive: true, mode: 0o700 });
  const links = new Map<string, { partnerId: string; context?: number }>();
  const known = new Map<string, Identity>();
  for (const id of await fs.readdir(store)) {
    if (!/^[a-f0-9]{64}$/.test(id)) continue;
    const info = await read<Identity>(path.join(store, id, "profile.json"));
    if (info) known.set(id, info);
  }
  for (const s of sessions) {
    if (!s.cwd || !path.isAbsolute(s.cwd)) continue;
    const info = await identity(s.cwd, s.agent);
    const dir = path.join(store, info.id);
    if (!known.has(info.id)) {
      await fs.mkdir(dir, { recursive:true, mode:0o700 });
      await save(path.join(dir, "profile.json"), info);
      known.set(info.id, info);
    }
    const context = await updateLog(s, dir).catch(() => undefined);
    links.set(s.key, { partnerId: info.id, context });
  }
  const dex = await Promise.all([...known.values()].map(profile));
  return { links, dex };
}

// A late poll must not replace a newer offset.
let queue = Promise.resolve();
export function syncPartners(sessions: Session[]) {
  const job = queue.then(() => sync(sessions));
  queue = job.then(() => {}, () => {});
  return job;
}
