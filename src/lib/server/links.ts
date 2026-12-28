import "server-only";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Remembers which Ghostty terminal belongs to which agent, beyond what titles can tell us:
 * - launches: tabs Agent Deck opened, keyed by the AGENT_DECK_LAUNCH id set in their environment
 * - pids: tabs the user linked by hand, keyed by agent pid
 */
export type Store = { lastFolder?: string; launches: Record<string, { terminalId: string; at: number }>; pids: Record<string, string | { terminalId: string; startedAt: number }> };

const FILE = path.join(os.homedir(), "Library", "Caches", "agent-deck", "links.json");
let store: Store | undefined;

async function load(): Promise<Store> {
  if (store) return store;
  try {
    store = JSON.parse(await fs.readFile(FILE, "utf8"));
  } catch {
    store = { launches: {}, pids: {} };
  }
  store!.launches ??= {};
  store!.pids ??= {};
  return store!;
}

async function save() {
  await fs.mkdir(path.dirname(FILE), { recursive: true });
  await fs.writeFile(FILE, JSON.stringify(store));
}

export async function getLinks() {
  return load();
}

export async function rememberLaunch(launchId: string, terminalId: string, cwd: string) {
  const s = await load();
  // Keep a month of launches; older tabs are long gone.
  const cutoff = Date.now() - 30 * 86400_000;
  for (const [k, v] of Object.entries(s.launches)) if (v.at < cutoff) delete s.launches[k];
  s.lastFolder = cwd;
  if (terminalId) s.launches[launchId] = { terminalId, at: Date.now() };
  await save();
}

export async function linkPid(pid: number, startedAt: number, terminalId: string, livePids: number[]) {
  const s = await load();
  for (const k of Object.keys(s.pids)) if (!livePids.includes(Number(k))) delete s.pids[k];
  // A terminal belongs to one agent at a time.
  for (const [k, v] of Object.entries(s.pids)) if ((typeof v === "string" ? v : v.terminalId) === terminalId) delete s.pids[k];
  s.pids[String(pid)] = { terminalId, startedAt };
  await save();
}
