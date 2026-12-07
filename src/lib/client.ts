"use client";
import type { Session, SessionStatus } from "./types";

export type ClientSession = Omit<Session, "transcript"> & { hasTranscript: boolean };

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

export const STATUS: Record<SessionStatus, { label: string; color: "blue" | "yellow" | "red" | "green"; dot: string; hint: string }> = {
  running: { label: "Running", color: "blue", dot: "bg-chart-1", hint: "Working on a turn right now" },
  waiting: { label: "Waiting", color: "yellow", dot: "bg-chart-3", hint: "Idle — waiting for your next message" },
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

type DesktopBridge = { pickFolder: (p: string) => Promise<string | null>; focusApp: () => Promise<void> };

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
