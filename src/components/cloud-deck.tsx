"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowUp, BookOpen, Bot, ChevronRight, Cloud, Laptop, Plus, Terminal } from "lucide-react";
import { useSessionRoster } from "./resident-sessions";
import { Residents } from "./residents";
import { RenameSession } from "./rename-session";
import { CompanionDex } from "./companion-dex";
import { DeckLogo, Companion } from "./party";
import { toast } from "sonner";

import type { Partner } from "@/lib/progression";

type Snapshot = { partners?: (Partner | null)[]; workspace: string; sessions: { id: string; name?: string; started: number }[]; output: string };
const label = (id: string) => (id.startsWith("claude") ? "Claude Code" : "Codex");
const button = "min-h-11 rounded-lg bg-muted px-3 font-medium hover:bg-accent hover:text-accent-foreground disabled:opacity-50";
const controls = [
  ["Escape", "Esc"],
  ["Tab", "Tab"],
  ["Up", "↑"],
  ["Down", "↓"],
  ["Enter", "Enter"],
  ["C-c", "Ctrl C"],
];

async function request(id: string, body?: object) {
  const response = await fetch("/api/cloud?id=" + encodeURIComponent(id), {
    headers: { "x-agent-deck": "1", "content-type": "application/json" },
    ...(body && { method: "POST", body: JSON.stringify({ id, ...body }) }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

function CloudAgents({ close }: { close: () => void }) {
  const roster = useSessionRoster();
  return <Residents cloud roster={roster.rows} refreshRoster={roster.refresh} onClose={close} />;
}

export function CloudDeck({ remote }: { remote: boolean }) {
  const [residents, showResidents] = useState(false);
  const [dex, showDex] = useState("");
  const [id, select] = useState("");
  const [data, update] = useState<Snapshot>();
  const [error, report] = useState("");
  const [busy, setBusy] = useState(false);
  const [drafts, edit] = useState<Record<string, string>>({});
  const pane = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  const name = data?.sessions.find(s => s.id === id)?.name;
  const draft = drafts[id] ?? "";
  const Icon = remote ? Cloud : Laptop;

  useEffect(() => {
    if (residents) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const snapshot: Snapshot = await request(id);
        if (stopped) return;
        update(snapshot);
        report("");
        if (id && !snapshot.sessions.some((s) => s.id === id)) {
          select("");
          toast("Session ended. Check the agent installation if this was unexpected.");
        }
      } catch (e) {
        if (!stopped) report(e instanceof Error ? e.message : "Connection lost");
      } finally {
        if (!stopped) timer = setTimeout(refresh, id ? 950 : 3000);
      }
    }
    refresh();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [id, residents]);

  useEffect(() => {
    if (pane.current && follow.current) pane.current.scrollTop = pane.current.scrollHeight;
  }, [data?.output]);

  function open(next: string) {
    follow.current = true;
    update((prev) => prev && { ...prev, output: "" });
    select(next);
  }

  async function act(action: string, fields = {}) {
    setBusy(true);
    try {
      const result = await request(id, { action, ...fields });
      if (action === "start") open(result.id);
      if (action === "end") open("");
      if (action === "send") edit((prev) => ({ ...prev, [id]: "" }));
      follow.current = true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Action failed");
    } finally {
      setBusy(false);
    }
  }

  if (residents) return (
    <div className="h-dvh overflow-hidden bg-background">
      <CloudAgents close={() => showResidents(false)} />
    </div>
  );

  return (
    <main className="party portable flex h-dvh flex-col pb-[max(1rem,env(safe-area-inset-bottom))]">
      <header className="skyline flex shrink-0 items-center gap-3">
        {id ? (
          <button disabled={busy} onClick={() => open("")} className="p-3" aria-label="Sessions">
            <ArrowLeft size={20} />
          </button>
        ) : (
          <DeckLogo/>
        )}
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-lg font-semibold tracking-tight">{id ? name || label(id) : "Agent Deck"}</h1>
          <p className="flex items-center gap-1 truncate text-xs text-muted-foreground">
            <Icon size={13}/>
            <span className="shrink-0">{remote ? "Cloud" : "Local preview"}</span>
            <span className="truncate" title={data?.workspace}>· {data?.workspace ?? "Connecting…"}</span>
            {id && <span className="shrink-0">· {id.slice(-5)}</span>}
          </p>
        </div>
        {id && <RenameSession key={id} title={name || label(id)} custom={!!name} save={async next => {
          await request(id, { action: "rename", name: next });
          update(prev => prev && { ...prev, sessions: prev.sessions.map(s => s.id === id ? { ...s, name: next } : s) });
        }}/>}
        {!id && <button className="dex-open" onClick={() => showResidents(true)}><Bot size={17} />Agents</button>}
        {!id && <button className="dex-open" onClick={()=>showDex("all")} aria-label="Companion Dex" title="Companion Dex"><BookOpen size={17} /><span>Dex</span></button>}
        {id && (
          <button
            className="min-h-11 text-sm font-medium text-destructive"
            disabled={busy}
            onClick={() => confirm("Stop this agent and close its terminal?") && act("end")}
          >
            End session
          </button>
        )}
      </header>
      {dex && <CompanionDex selected={dex} select={showDex} partners={data?.partners?.filter((p): p is Partner => !!p) ?? []}/>}
      {error && (
        <p role="alert" className="py-3 text-destructive">
          {error}
        </p>
      )}
      {!id ? (
        <section className="overflow-y-auto pb-8">
          <div className="cloud-launcher">
            <h2>Start a session</h2>
            <div className="grid grid-cols-2 gap-3">
              {["claude", "codex"].map((agent) => (
                <button
                  key={agent}
                  disabled={busy || !data || !!error}
                  onClick={() => act("start", { agent })}
                  className="cloud-provider disabled:opacity-60"
                >
                  <Companion id={agent} partner={data?.partners?.find(p => p?.agent === agent) ?? undefined} />
                  {label(agent)}
                  <Plus size={18} />
                </button>
              ))}
            </div>
          </div>

          <h2 className="mt-8 mb-3 flex items-center gap-2 text-lg font-semibold tracking-tight">
            Open sessions
            {data && <span className="session-count">{data.sessions.length}</span>}
          </h2>
          {!data && !error && <p role="status" className="text-muted-foreground">Loading sessions…</p>}
          {data?.sessions.length === 0 && (
            <div className="cloud-empty">
              <Terminal size={22} />
              <h3>No open sessions</h3>
              <p>Choose an agent above. You can return to a session while the host stays on.</p>
            </div>
          )}
          {!!data?.sessions.length && (
            <div className="session-group">
              {data.sessions.map((s) => (
                <button
                  key={s.id}
                  onClick={() => open(s.id)}
                  disabled={busy}
                  className="party-card w-full gap-3 text-left"
                >
                  <Companion id={s.id} partner={data.partners?.find(p => p?.agent === s.id.split("-")[0]) ?? undefined} />
                  <span className="task">
                    <strong>{s.name || label(s.id)}</strong>
                    <span>{s.name && label(s.id) + " · "}{s.id.slice(-5)}</span>
                  </span>
                  <time className="text-xs text-muted-foreground" dateTime={new Date(s.started).toISOString()}>
                    {new Date(s.started).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
                  </time>
                  <ChevronRight className="text-muted-foreground" size={16} />
                </button>
              ))}
            </div>
          )}
        </section>
      ) : (
        <>
          <pre
            ref={pane}
            onScroll={(e) => {
              const p = e.currentTarget;
              follow.current = p.scrollHeight - p.scrollTop - p.clientHeight < 35;
            }}
            className="my-3 min-h-0 flex-1 overflow-auto rounded-2xl bg-muted p-4 font-mono text-[clamp(12px,3.2vw,15px)] leading-relaxed text-foreground"
          >
            {data?.output.trimEnd() || "Connecting…"}
          </pre>
          <div className="mb-2 flex shrink-0 gap-1 overflow-x-auto">
            {controls.map(([key, name]) => (
              <button
                key={key}
                aria-label={key}
                disabled={busy || !!error}
                className={button + " grow whitespace-nowrap !px-2"}
                onClick={() => act("key", { key })}
              >
                {name}
              </button>
            ))}
          </div>
          <form
            className="message-composer flex shrink-0 items-end gap-2 p-2"
            onSubmit={(e) => {
              e.preventDefault();
              act("send", { text: draft });
            }}
          >
            <textarea
              aria-label="Message"
              rows={1}
              disabled={busy}
              placeholder={"Message " + label(id)}
              className="field-sizing-content min-w-0 flex-1 resize-none p-1 text-base outline-none"
              value={draft}
              onChange={(e) => edit({ ...drafts, [id]: e.target.value })}
            />
            <button
              className="grid shrink-0 place-items-center bg-(--control) text-(--control-foreground) disabled:opacity-40"
              aria-label="Send"
              disabled={!draft.trim() || busy || !!error}
            >
              <ArrowUp size={20} />
            </button>
          </form>
        </>
      )}
    </main>
  );
}
