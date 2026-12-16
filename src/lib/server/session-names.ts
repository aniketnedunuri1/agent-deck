import "server-only";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Session } from "../types";

const dir = path.join(os.homedir(), "Library", "Application Support", "Agent Deck");
const file = path.join(dir, "session-names.json");
type Names = Record<string, { name: string; startedAt?: number }>;

export function validName(name: unknown): name is string {
  return typeof name === "string" && name.length <= 120 && !/\p{Cc}/u.test(name);
}

function readNames(): Names {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}

function save(names: Names) {
  mkdirSync(dir, { recursive: true });
  const temp = path.join(dir, randomUUID() + ".tmp");
  writeFileSync(temp, JSON.stringify(names), { mode: 0o600 });
  renameSync(temp, file);
}

export function renameSession(key: string, name: string, startedAt?: number) {
  const names = readNames();
  if (name.trim()) names[key] = { name: name.trim(), startedAt };
  else if (names[key]) delete names[key];
  else return;
  save(names);
}

export function sessionNames(sessions: Session[] = []): Names {
  try {
    return resolveNames(sessions);
  } catch {
    // A damaged or unavailable preferences file must not hide the sessions.
    return {};
  }
}

// New terminals can acquire a durable transcript ID after their first message.
function resolveNames(sessions: Session[]) {
  const names = readNames();
  let changed = false;
  for (const s of sessions) {
    if (!s.pid) continue;
    const temporary = s.agent + ":pid-" + s.pid;
    const pending = names[temporary];
    if (!pending) continue;
    const sameProcess = Math.abs((pending.startedAt ?? 0) - s.startedAt) < 2500;
    if (sameProcess && temporary === s.key) continue;
    if (sameProcess) names[s.key] ??= { name: pending.name };
    delete names[temporary];
    changed = true;
  }
  if (changed) save(names);
  return names;
}
