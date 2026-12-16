import type { Session } from "../types";
import type { Terminal } from "./ghostty";
import type { Store } from "./links";

type Process = { pid: number; startedAt: number; cwd?: string; command: string; launchId?: string };
type Rollout = { summary: { sessionId: string; startedAt?: number; cwd?: string; subagent?: boolean; originator?: string } };
type Binding = { startedAt: number; id: string; launchId?: string; cwd?: string };

export const terminalTitle = (name: string) =>
  name.replace(/^[^\p{L}\p{N}~/]+/u, "").split(/\s+\|\s+/)[0].trim().toLowerCase();

// An updated file can belong to any existing conversation in the folder.
// Only associate a new TUI with a unique startup or an explicit resume ID.
export function createCodexMatcher() {
  let bindings = new Map<number, Binding>();
  return function match<T extends Rollout>(live: Process[], items: T[], titles: Map<number, string>, names: Map<string, string>) {
    const result = new Map<number, T>();
    const next = new Map<number, Binding>();
    const roots = items.filter(r => !r.summary.subagent);
    const reserved = new Set<string>();
    const pending: Process[] = [];
    for (const p of live) {
      const old = bindings.get(p.pid);
      const same = old && old.cwd === p.cwd && old.launchId === p.launchId && Math.abs(old.startedAt - p.startedAt) < 2000;
      const resume = p.command.match(/^(?:\S+\s+)?(?:\S+\/)?codex(?:\.js)?\s+resume\s+([\da-f-]{36})(?:\s|$)/i);
      const id = resume?.[1] ?? (same ? old.id : undefined);
      if (id) {
        next.set(p.pid, { id, startedAt: p.startedAt, cwd: p.cwd, launchId: p.launchId });
        reserved.add(id);
      } else if (!/^(?:\S+\s+)?(?:\S+\/)?codex(?:\.js)?\s+resume\b/.test(p.command)) {
        pending.push(p);
      }
    }
    const claims = new Map<string, number>();
    const candidates = pending.map(p => {
      const title = titles.get(p.pid);
      const possible = roots.filter(({ summary: s }) =>
        !reserved.has(s.sessionId) && !!p.cwd && p.cwd === s.cwd &&
        (!s.originator || s.originator === "codex-tui") &&
        s.startedAt !== undefined && Math.abs(s.startedAt - p.startedAt) <= 2500);
      const exact = title ? possible.filter(r => {
        const name = names.get(r.summary.sessionId);
        return name && terminalTitle(name) === terminalTitle(title);
      }) : [];
      // Don't attach an unrelated named conversation to a new, empty terminal.
      const matches = exact.length ? exact : possible.filter(r => !title || !names.has(r.summary.sessionId));
      for (const { summary: s } of matches) claims.set(s.sessionId, (claims.get(s.sessionId) ?? 0) + 1);
      return { p, matches };
    });
    for (const { p, matches } of candidates) {
      if (matches.length !== 1) continue;
      const id = matches[0].summary.sessionId;
      if (claims.get(id) === 1) next.set(p.pid, { id, startedAt: p.startedAt, cwd: p.cwd, launchId: p.launchId });
    }
    bindings = next;
    for (const [pid, { id }] of next) {
      if ([...next.values()].filter(b => b.id === id).length !== 1) continue;
      const files = roots.filter(r => r.summary.sessionId === id);
      const title = titles.get(pid);
      const name = names.get(id);
      if (title && name && terminalTitle(title) !== terminalTitle(name)) continue;
      if (files.length === 1) result.set(pid, files[0]);
    }
    return result;
  };
}

export function matchTerminals(sessions: Session[], terminals: Terminal[], links: Store) {
  const live = sessions.filter(s => s.live);
  const claims = new Map<string, Session[]>();
  const unmatched: Session[] = [];
  for (const s of live) {
    const manual = links.pids[String(s.pid)];
    const id = (s.launchId && links.launches[s.launchId]?.terminalId) ||
      (typeof manual === "object" && Math.abs(s.startedAt - manual.startedAt) < 2000 && manual.terminalId);
    if (id) claims.set(id, [...(claims.get(id) ?? []), s]);
    else unmatched.push(s);
  }
  function attach(s: Session, t: Terminal) {
    s.terminalId = t.id;
    s.terminalName = t.name;
  }
  for (const t of terminals) {
    const owners = claims.get(t.id);
    if (owners?.length === 1) attach(owners[0], t);
  }
  // A folder, a generic tab label or a shared title prefix is not an identity.
  const available = terminals.filter(t => !claims.has(t.id));
  const matches = unmatched.map(s => {
    const title = terminalTitle(s.title);
    return { s, tabs: available.filter(t => title.length > 3 && title !== "new session" &&
      title !== s.agent && t.cwd === s.cwd && terminalTitle(t.name) === title) };
  });
  for (const { s, tabs } of matches) {
    if (tabs.length === 1 && matches.filter(m => m.tabs.includes(tabs[0])).length === 1) attach(s, tabs[0]);
  }
}

export function sameTarget(session: Session, body: Record<string, unknown>) {
  return session.live && !!session.pid && session.pid === body.pid && !!session.terminalId &&
    session.terminalId === body.terminalId && typeof body.startedAt === "number" &&
    Math.abs(session.startedAt - body.startedAt) < 2000;
}
