"use client";
import type { Session, SessionStatus } from "./types";

export type ClientSession = Omit<Session, "transcript"> & {
  hasTranscript: boolean; customName?: boolean; partnerId?: string; context?: number;
  /** A shared task uses the queue even when its worker runs on the Mac. */
  sharedTask?: true;
};

// A new terminal acquires a transcript key after the first turn. Keep its
// composer mounted through that transition, but always send the current key.
export function localViewKey(s: ClientSession) {
  return s.live && s.launchId && s.pid ? `launch:${s.launchId}:${s.pid}` : s.key;
}

export async function act(body: Record<string, unknown>) {
  const res = await fetch("/api/actions", {
    method: "POST",
    headers: { "content-type": "application/json", "x-agent-deck": "1" },
    body: JSON.stringify(body),
  });
  const j = await res.json().catch(() => ({ ok: false, error: "No response" }));
  if (!j.ok) throw new Error(j.error ?? "Action failed");
  return j;
}

export const STATUS: Record<SessionStatus, { label: string; color: "gray" | "blue" | "yellow" | "red" | "green"; dot: string; hint: string }> = {
  running: { label: "Running", color: "blue", dot: "bg-chart-1", hint: "Working on a turn right now" },
  waiting: { label: "Idle", color: "gray", dot: "bg-muted-foreground", hint: "Ready for another message" },
  stopped: { label: "Stopped", color: "red", dot: "bg-destructive", hint: "Process is suspended (Ctrl-Z)" },
  completed: { label: "Completed", color: "green", dot: "bg-chart-2", hint: "Process has exited" },
};

export function ago(ts: number, now = Date.now()) {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 10) return "now";
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.round(h / 24)}d`;
}

export function shortPath(p?: string, home?: string) {
  if (!p) return "";
  return home && p.startsWith(home) ? "~" + p.slice(home.length) : p;
}

type DesktopBridge = {
  openTerminal?: (taskId:string, choice?:string) => Promise<{
    error?:string; local?:boolean; choices?:{id:string;name:string}[];
  }>;
  openLocal?: () => Promise<void>; pickFolder: (p: string) => Promise<string | null>; focusApp: () => Promise<void> };

/** Native helpers exposed by the desktop shell (undefined in a normal browser). */
export function desktop(): DesktopBridge | undefined {
  return typeof window === "undefined" ? undefined : (window as unknown as { agentDeck?: DesktopBridge }).agentDeck;
}

/** Ghostty may pull itself forward when a tab opens; take focus back a couple of times. */
export function refocusApp() {
  const d = desktop();
  if (!d) return window.focus();
  for (const ms of [150, 600, 1400]) setTimeout(() => d.focusApp(), ms);
}

export const DISPLAY = {
  ...STATUS,
  input: {label: "Needs input", hint: "Open the session to answer a question or review a request", dot: "bg-chart-3", color: "yellow"},
  error: {label: "Error", hint: "The agent reported a turn error", dot: "bg-destructive", color: "red"},
  done: {label: "Done", hint: "Turn finished in the last 30 seconds", dot: "bg-chart-2", color: "green"},
} as const;

export function sessionState(s: Session) {
  if (s.status === "stopped") return "stopped";
  if (s.live && s.attention) return s.attention;
  return s.status;
}

export function displayState(s: Session, now: number) {
  const state = sessionState(s);
  if ((state === "waiting" || state === "completed") && s.finishedAt && now >= s.finishedAt && now - s.finishedAt < 30_000) return "done";
  return state;
}

export function hasUnreadReply(s: Session, seen?: number) {
  return s.live && sessionState(s) === "waiting" && !!s.finishedAt && s.finishedAt !== seen;
}

// Only the trusted desktop page needs the loopback relay. The phone already
// runs at the cloud origin and the Mac history window stays entirely local.
export function deckFetch(path: string, options: RequestInit) {
  if (window.location.pathname !== "/shared") return fetch(path,options);
  const url = new URL(path, window.location.origin);
  const headers = new Headers(options.headers);
  headers.set("x-deck-route", url.pathname.slice("/api/".length));
  return fetch("/api/shared"+url.search,{...options,headers});
}
