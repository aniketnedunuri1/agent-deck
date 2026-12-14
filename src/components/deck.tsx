"use client";

import * as React from "react";
import { useTheme } from "next-themes";
import { toast } from "sonner";
import {
  Bot,
  CircleCheck,
  CircleDot,
  CirclePause,
  Clock,
  Folder,
  Inbox,
  Layers,
  Loader,
  Moon,
  Plus,
  RefreshCw,
  Search,
  Sun,
  TerminalSquare,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Tag } from "@/components/tag";
import { CommandMenu } from "@/components/command-menu";
import { NewSessionDialog } from "@/components/new-session-dialog";
import { SessionDetail } from "@/components/session-detail";
import { act, ago, shortPath, STATUS, type ClientSession } from "@/lib/client";
import { AGENTS, agentInfo, type AgentId, type SessionStatus } from "@/lib/types";
import { cn } from "@/lib/utils";

type Filter = { status: SessionStatus | "all" | "live"; agent: AgentId | "all" };
type Meta = { installed: AgentId[]; recentDirs: string[]; home: string };

const STATUS_ICONS: Record<SessionStatus, React.ComponentType<{ className?: string }>> = {
  running: Loader,
  waiting: Clock,
  stopped: CirclePause,
  completed: CircleCheck,
};

export function Deck() {
  const [sessions, setSessions] = React.useState<ClientSession[] | null>(null);
  const [ghostty, setGhostty] = React.useState<string>("ok");
  const [meta, setMeta] = React.useState<Meta>({ installed: [], recentDirs: [], home: "" });
  const [filter, setFilter] = React.useState<Filter>({ status: "live", agent: "all" });
  const [days, setDays] = React.useState("2");
  const [selected, setSelected] = React.useState<string | null>(null);
  const [newOpen, setNewOpen] = React.useState(false);
  const [cmdOpen, setCmdOpen] = React.useState(false);
  const [now, setNow] = React.useState(0);
  const [refreshing, setRefreshing] = React.useState(false);
  const prev = React.useRef<Map<string, SessionStatus>>(new Map());
  // A session we just launched; selected as soon as its agent process shows up.
  const awaiting = React.useRef<{ launchId: string; until: number } | null>(null);

  const load = React.useCallback(async () => {
    try {
      const r = await fetch(`/api/sessions?days=${days}`);
      const j = await r.json();
      const list: ClientSession[] = j.sessions;
      // Let you know when an agent finishes a turn or exits.
      if (prev.current.size) {
        for (const s of list) {
          const before = prev.current.get(s.key);
          if (before === "running" && s.status !== "running") {
            const msg = s.status === "waiting" ? "finished — waiting for you" : STATUS[s.status].label.toLowerCase();
            toast(`${agentInfo(s.agent).label}: ${s.title}`, { description: msg });
            if (document.hidden && "Notification" in window && Notification.permission === "granted")
              new Notification(s.title, { body: `${agentInfo(s.agent).label} ${msg}` });
          }
        }
      }
      prev.current = new Map(list.map((s) => [s.key, s.status]));
      const w = awaiting.current;
      if (w) {
        const hit = list.find((s) => s.launchId === w.launchId);
        if (hit) {
          setSelected(hit.key);
          awaiting.current = null;
        } else if (Date.now() > w.until) awaiting.current = null;
      }
      setSessions(list);
      setGhostty(j.ghostty);
      setNow(Date.now());
    } catch {
      /* server restarting */
    }
  }, [days]);

  React.useEffect(() => {
    load();
    const t = setInterval(load, 2500);
    return () => clearInterval(t);
  }, [load]);

  React.useEffect(() => {
    fetch("/api/meta").then((r) => r.json()).then(setMeta).catch(() => {});
    if ("Notification" in window && Notification.permission === "default") Notification.requestPermission();
  }, []);

  React.useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.closest("input, textarea, [contenteditable]");
      if (e.key === "k" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setCmdOpen((o) => !o);
      } else if (e.key === "n" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setNewOpen(true);
      } else if (e.key === "Escape" && !typing && !cmdOpen && !newOpen && !e.defaultPrevented) {
        setSelected(null);
      }
    };
    document.addEventListener("keydown", down);
    return () => document.removeEventListener("keydown", down);
  }, [cmdOpen, newOpen]);

  const [deleting, setDeleting] = React.useState(false);

  async function deleteChat(session: ClientSession) {
    if (deleting) return;
    if (session.live && !session.terminalId) {
      toast.error("Link this chat to its Ghostty terminal in the session details first.");
      return;
    }
    const effects = [
      session.live && `Close Ghostty terminal “${session.terminalName || session.terminalId}” and end its session.`,
      session.hasTranscript && "Permanently delete the local chat transcript.",
    ].filter(Boolean).join("\n");
    if (!window.confirm(`Delete “${session.title}”?\n\n${effects}`)) return;
    setDeleting(true);
    try {
      await act({
        action: "delete", key: session.key, pid: session.pid, terminalId: session.terminalId,
        startedAt: session.startedAt, hasTranscript: session.hasTranscript,
      });
      setSessions((list) => list?.filter((s) => s.key !== session.key) ?? null);
      setSelected((current) => current === session.key ? null : current);
      toast.success("Chat deleted");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn’t delete the chat");
    } finally {
      await load();
      setDeleting(false);
    }
  }

  const all = sessions ?? [];
  const visible = all.filter(
    (s) =>
      (filter.agent === "all" || s.agent === filter.agent) &&
      (filter.status === "all" || (filter.status === "live" ? s.live : s.status === filter.status)),
  );
  const count = (pred: (s: ClientSession) => boolean) => all.filter(pred).length;
  const current = all.find((s) => s.key === selected) ?? null;

  const statusNav: { id: Filter["status"]; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: "live", label: "Active", icon: CircleDot },
    { id: "running", label: "Running", icon: Loader },
    { id: "waiting", label: "Waiting", icon: Clock },
    { id: "stopped", label: "Stopped", icon: CirclePause },
    { id: "completed", label: "Completed", icon: CircleCheck },
    { id: "all", label: "All sessions", icon: Layers },
  ];
  const agentsShown = AGENTS.filter((a) => meta.installed.includes(a.id) || all.some((s) => s.agent === a.id));
  const statusLabel = statusNav.find((n) => n.id === filter.status)!.label;

  return (
    <div className="flex h-dvh overflow-hidden">
      {/* Sidebar */}
      <aside className="flex w-60 shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground">
        <div className="app-drag flex h-11 items-center gap-2 px-3 pl-20">
          <div className="flex size-5 items-center justify-center rounded-sm bg-foreground text-background">
            <TerminalSquare className="size-3.5" />
          </div>
          <span className="text-sm font-medium text-foreground">Agent deck</span>
        </div>
        <div className="px-2">
          <button
            onClick={() => setCmdOpen(true)}
            className="flex h-7 w-full items-center gap-2 rounded-md px-2 text-sm transition-colors duration-150 hover:bg-sidebar-accent"
          >
            <Search className="size-4" />
            Search
            <kbd className="ml-auto">⌘K</kbd>
          </button>
          <button
            onClick={() => setNewOpen(true)}
            className="flex h-7 w-full items-center gap-2 rounded-md px-2 text-sm transition-colors duration-150 hover:bg-sidebar-accent"
          >
            <Plus className="size-4" />
            New session
            <kbd className="ml-auto">⌘N</kbd>
          </button>
        </div>

        <nav className="mt-4 flex-1 space-y-4 overflow-y-auto px-2">
          <div>
            <p className="px-2 pb-1 text-[11px] uppercase tracking-wider text-muted-foreground">Status</p>
            {statusNav.map((n) => {
              const c =
                n.id === "all" ? all.length : n.id === "live" ? count((s) => s.live) : count((s) => s.status === n.id);
              return (
                <NavRow
                  key={n.id}
                  active={filter.status === n.id}
                  onClick={() => setFilter((f) => ({ ...f, status: n.id }))}
                  icon={n.icon}
                  label={n.label}
                  count={c}
                  dot={n.id !== "all" && n.id !== "live" ? STATUS[n.id as SessionStatus].dot : undefined}
                  pulse={n.id === "running" && c > 0}
                />
              );
            })}
          </div>
          <div>
            <p className="px-2 pb-1 text-[11px] uppercase tracking-wider text-muted-foreground">Agents</p>
            <NavRow
              active={filter.agent === "all"}
              onClick={() => setFilter((f) => ({ ...f, agent: "all" }))}
              icon={Bot}
              label="All agents"
              count={all.length}
            />
            {agentsShown.map((a) => (
              <NavRow
                key={a.id}
                active={filter.agent === a.id}
                onClick={() => setFilter((f) => ({ ...f, agent: a.id }))}
                label={a.label}
                count={count((s) => s.agent === a.id)}
                badge={<AgentMark agent={a.id} />}
              />
            ))}
          </div>
        </nav>

        <div className="space-y-2 border-t border-sidebar-border p-3">
          <GhosttyState state={ghostty} />
          <div className="flex items-center gap-2">
            <Select value={days} onValueChange={setDays}>
              <SelectTrigger size="sm" className="h-7 flex-1 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="1">History: 1 day</SelectItem>
                <SelectItem value="2">History: 2 days</SelectItem>
                <SelectItem value="7">History: 7 days</SelectItem>
                <SelectItem value="30">History: 30 days</SelectItem>
              </SelectContent>
            </Select>
            <ThemeToggle />
          </div>
        </div>
      </aside>

      {/* Main */}
      <div className="flex min-w-0 flex-1">
        <div className={cn("flex min-w-0 flex-1 flex-col", current && "hidden lg:flex")}>
          <header className="app-drag flex h-11 shrink-0 items-center gap-2 border-b px-4">
            <span className="text-sm text-muted-foreground">Sessions</span>
            <span className="text-sm text-muted-foreground">/</span>
            <span className="text-sm">{statusLabel}</span>
            {filter.agent !== "all" && (
              <>
                <span className="text-sm text-muted-foreground">/</span>
                <span className="text-sm">{agentInfo(filter.agent).label}</span>
              </>
            )}
            <div className="app-no-drag ml-auto flex items-center gap-1">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="text-muted-foreground"
                    onClick={async () => {
                      setRefreshing(true);
                      await load();
                      setRefreshing(false);
                    }}
                  >
                    <RefreshCw className={cn("size-4", refreshing && "animate-spin")} />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Refresh — updates every few seconds</TooltipContent>
              </Tooltip>
              <Button size="sm" onClick={() => setNewOpen(true)}>
                <Plus className="size-4" />
                New session
              </Button>
            </div>
          </header>

          <div className="flex-1 overflow-y-auto">
            <div className="px-6 pt-10 pb-4 md:px-10">
              <h1 className="text-3xl font-semibold tracking-tight">{statusLabel}</h1>
              <p className="mt-1 text-sm text-muted-foreground">
                Every agent session in your terminals, across Claude Code, Codex and the rest.
              </p>
              <StatStrip sessions={all} />
            </div>
            <div className="px-3 pb-10 md:px-7">
              {sessions === null ? (
                <div className="space-y-2 px-3">
                  {Array.from({ length: 6 }).map((_, i) => (
                    <Skeleton key={i} className="h-12 w-full" />
                  ))}
                </div>
              ) : visible.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-3 py-24 text-center">
                  <Inbox className="size-8 text-muted-foreground/60" strokeWidth={1.5} />
                  <p className="text-sm text-muted-foreground">No sessions here</p>
                  <Button variant="outline" size="sm" onClick={() => setNewOpen(true)}>
                    <Plus className="size-4" />
                    New session
                  </Button>
                </div>
              ) : (
                <SessionList
                  sessions={visible}
                  selected={selected}
                  onSelect={setSelected}
                  onDeleteChat={deleteChat}
                  deleting={deleting}
                  now={now}
                  home={meta.home}
                  compact={!!current}
                />
              )}
            </div>
          </div>
        </div>

        {current && (
          <SessionDetail
            key={current.key}
            session={current}
            home={meta.home}
            now={now}
            onClose={() => setSelected(null)}
            onChanged={load}
          />
        )}
      </div>

      <CommandMenu
        open={cmdOpen}
        onOpenChange={setCmdOpen}
        sessions={all}
        onSelect={(k) => setSelected(k)}
        onNew={() => setNewOpen(true)}
        onFilter={(status) => setFilter((f) => ({ ...f, status }))}
      />
      <NewSessionDialog
        key={newOpen ? "open" : "closed"}
        open={newOpen}
        onOpenChange={setNewOpen}
        installed={meta.installed}
        recentDirs={meta.recentDirs}
        home={meta.home}
        defaultAgent={filter.agent !== "all" ? filter.agent : undefined}
        onLaunched={(launchId) => {
          awaiting.current = { launchId, until: Date.now() + 30_000 };
          setTimeout(load, 800);
        }}
      />
    </div>
  );
}

function NavRow({
  active,
  onClick,
  icon: Icon,
  label,
  count,
  dot,
  pulse,
  badge,
}: {
  active: boolean;
  onClick: () => void;
  icon?: React.ComponentType<{ className?: string }>;
  label: string;
  count: number;
  dot?: string;
  pulse?: boolean;
  badge?: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      className={cn(
        "flex h-7 w-full items-center gap-2 rounded-md px-2 text-sm transition-colors duration-150 hover:bg-sidebar-accent",
        active && "bg-sidebar-accent text-sidebar-accent-foreground",
      )}
    >
      {badge ?? (Icon && <Icon className="size-4" />)}
      <span className="truncate">{label}</span>
      <span className="ml-auto flex items-center gap-1.5">
        {dot && count > 0 && <span className={cn("size-1.5 rounded-full", dot, pulse && "animate-pulse")} />}
        <span className="font-mono text-xs tabular-nums text-muted-foreground">{count}</span>
      </span>
    </button>
  );
}

export function AgentMark({ agent, className }: { agent: AgentId; className?: string }) {
  const a = agentInfo(agent);
  return (
    <Tag color={a.color} className={cn("h-4 shrink-0 justify-center px-1 font-mono text-[10px] tracking-tight", className)}>
      {a.mark}
    </Tag>
  );
}

export function StatusPill({ status }: { status: SessionStatus }) {
  const s = STATUS[status];
  const Icon = STATUS_ICONS[status];
  return (
    <Tag color={s.color} className="gap-1">
      <Icon className={cn("size-3", status === "running" && "animate-spin [animation-duration:2.5s]")} />
      {s.label}
    </Tag>
  );
}

function StatStrip({ sessions }: { sessions: ClientSession[] }) {
  const stats: { label: string; status: SessionStatus }[] = [
    { label: "Running", status: "running" },
    { label: "Waiting", status: "waiting" },
    { label: "Stopped", status: "stopped" },
    { label: "Completed", status: "completed" },
  ];
  return (
    <div className="mt-6 grid grid-cols-2 divide-x rounded-lg border md:grid-cols-4">
      {stats.map((s) => (
        <div key={s.label} className="px-4 py-3">
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span className={cn("size-1.5 rounded-full", STATUS[s.status].dot)} />
            {s.label}
          </p>
          <p className="mt-1 font-mono text-xl font-medium tabular-nums">
            {sessions.filter((x) => x.status === s.status).length}
          </p>
        </div>
      ))}
    </div>
  );
}

function SessionList({
  sessions,
  selected,
  onSelect,
  onDeleteChat,
  deleting,
  now,
  home,
  compact,
}: {
  sessions: ClientSession[];
  selected: string | null;
  onSelect: (k: string) => void;
  deleting: boolean;
  onDeleteChat: (session: ClientSession) => void;
  now: number;
  home: string;
  compact: boolean;
}) {
  return (
    <div>
      <div className="flex h-9 items-center gap-3 border-b px-3 text-xs text-muted-foreground">
        <span className="w-24 shrink-0">Status</span>
        <span className="flex-1">Session</span>
        {!compact && <span className="hidden w-48 shrink-0 xl:block">Folder</span>}
        <span className="w-10 shrink-0 text-right">Active</span>
        <span className="w-7"><span className="sr-only">Actions</span></span>
      </div>
      {sessions.map((s) => (
        <div
          key={s.key}
          className={cn(
            "flex items-center rounded-md pr-3 hover:bg-accent/60",
            selected === s.key && "bg-accent",
          )}
        >
          <button
            onClick={() => onSelect(s.key)}
            className="flex min-w-0 flex-1 items-center gap-3 rounded-md px-3 py-2 text-left"
          >
            <span className="w-24 shrink-0">
              <StatusPill status={s.status} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2">
                <AgentMark agent={s.agent} />
                <span className="truncate text-sm font-medium">{s.title}</span>
                {s.live && !s.terminalId && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{s.tty}</span>
                    </TooltipTrigger>
                    <TooltipContent>Not matched to a Ghostty tab</TooltipContent>
                  </Tooltip>
                )}
              </span>
              {s.lastMessage && (
                <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                  {s.lastRole === "user" ? "You: " : ""}
                  {s.lastMessage}
                </span>
              )}
            </span>
            {!compact && (
              <span className="hidden w-48 shrink-0 items-center gap-1.5 truncate font-mono text-xs text-muted-foreground xl:flex">
                <Folder className="size-3.5 shrink-0" />
                <span className="truncate">{shortPath(s.cwd, home)}</span>
              </span>
            )}
            <span className="w-10 shrink-0 text-right font-mono text-xs tabular-nums text-muted-foreground">
              {ago(s.updatedAt, now)}
            </span>
          </button>
          <Button
            variant="ghost"
            size="icon-sm"
            className="size-7 shrink-0 text-muted-foreground"
            aria-label={`Delete chat: ${s.title}`}
            title="Delete chat"
            disabled={deleting}
            onClick={() => onDeleteChat(s)}
          >
            <Trash2 className="size-4" />
          </Button>
        </div>
      ))}
    </div>
  );
}

function GhosttyState({ state }: { state: string }) {
  const map: Record<string, { dot: string; text: string; hint: string }> = {
    ok: { dot: "bg-chart-2", text: "Ghostty connected", hint: "Focus, message and launch sessions in Ghostty" },
    "not-running": { dot: "bg-muted-foreground", text: "Ghostty not open", hint: "Open Ghostty to focus or message sessions" },
    "no-permission": {
      dot: "bg-destructive",
      text: "Allow automation",
      hint: "System Settings → Privacy & Security → Automation → allow control of Ghostty",
    },
  };
  const m = map[state] ?? map.ok;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <p className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
          <span className={cn("size-1.5 rounded-full", m.dot)} />
          {m.text}
        </p>
      </TooltipTrigger>
      <TooltipContent>{m.hint}</TooltipContent>
    </Tooltip>
  );
}

function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      className="text-muted-foreground"
      onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
      aria-label="Toggle theme"
    >
      <Sun className="size-4 dark:hidden" />
      <Moon className="hidden size-4 dark:block" />
    </Button>
  );
}

