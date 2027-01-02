"use client";

import * as React from "react";
import { useTheme } from "next-themes";
import { toast } from "sonner";
import {
  Bot,
  ChevronRight,
  CircleAlert,
  TriangleAlert,
  BookOpen,
  CircleCheck,
  CircleDot,
  CirclePause,
  Clock,
  Folder,
  Inbox,
  Layers,
  List,
  X,
  Loader,
  Moon,
  Plus,
  RefreshCw,
  Search,
  Sun,
  ArrowDownUp,
  PanelLeft,
  Trash2,
  Users,
  Map as MissionMap,
} from "lucide-react";
import { ContextMeter, matchesSession, residentCategory, ResidentRows, useSessionRoster } from "./resident-sessions";
import type { SessionSummary } from "@/lib/residents";
import { changeCard, dashboardChats, SharedTask } from "./shared-deck";
import { Residents } from "./residents";
import { WorkflowInbox } from "./workflow-inbox";
import { RenameChat, RenameSession } from "./rename-session";
import { Missions, useMissionHistory } from "./missions";
import { TeamTasks, useTeamHistory } from "./team-tasks";
import { runningTeam } from "@/lib/teams";
import { CompanionDex } from "./companion-dex";
import { stats, stages, type Partner } from "@/lib/progression";
import { DeckLogo, Companion, CompanionScene } from "./party";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Tag } from "@/components/tag";
import { CommandMenu } from "@/components/command-menu";
import { NewSessionDialog } from "@/components/new-session-dialog";
import { SessionDetail } from "@/components/session-detail";
import { act, ago, desktop, shortPath, DISPLAY, displayState, sessionState, hasUnreadReply, localViewKey, type ClientSession } from "@/lib/client";
import { AGENTS, agentInfo, type AgentId } from "@/lib/types";
import { cn } from "@/lib/utils";

type Filter = { status: ReturnType<typeof sessionState> | "all" | "live" | "unread"; agent: AgentId | "all" };
type Meta = { installed: AgentId[]; recentDirs: string[]; home: string };

const STATUS_ICONS: Record<keyof typeof DISPLAY, React.ComponentType<{ className?: string }>> = {
  input: CircleAlert, error: TriangleAlert, done: CircleCheck,
  running: Loader,
  waiting: Clock,
  stopped: CirclePause,
  completed: CircleCheck,
};

const visibleRowSelector = ".party-row:not(details:not([open]) *)";
const priority = {input: -2, error: -1, running: 0, waiting: 1, stopped: 2, completed: 3};

const readKey = "agent-deck.read-turns";

export function Deck({ shared = false, mac = false }: { shared?: boolean; mac?: boolean }) {
  const [read, setRead] = React.useState<Map<string, number>>(() => {
    if (typeof window === "undefined") return new Map();
    try { return new Map(JSON.parse(localStorage.getItem(readKey) ?? "[]")); }
    catch { return new Map(); }
  });
  const [sessions, setSessions] = React.useState<ClientSession[] | null>(null);
  const [dex, showDex] = React.useState("");
  const [sharedDex, setSharedDex] = React.useState(shared);
  function openDex(id: string, fromShared: boolean) {
    setSharedDex(fromShared);
    showDex(id);
  }
  const [partners, setPartners] = React.useState<Map<string,Partner>>(new Map());
  const knownStages = React.useRef(new Map<string,number>());
  const [localUnavailable, setLocalUnavailable] = React.useState(false);
  const [ghostty, setGhostty] = React.useState<string>("");
  const [meta, setMeta] = React.useState<Meta>({ installed: [], recentDirs: [], home: "" });
  const [filter, setFilter] = React.useState<Filter>({ status: "live", agent: "all" });
  const [days, setDays] = React.useState("2");
  const [selected, setSelected] = React.useState<string | null>(null);
  const [menu, toggle] = React.useState(false);
  const listPane = React.useRef<HTMLDivElement>(null);
  const navButton = React.useRef<HTMLButtonElement>(null);
  const sidebar = React.useRef<HTMLElement>(null);
  React.useEffect(() => {
    if (!menu) return;
    const narrow = window.matchMedia("(max-width: 767px)");
    const close = () => toggle(false);
    narrow.addEventListener("change", close);
    sidebar.current?.querySelector<HTMLButtonElement>(".commands")?.focus();
    const trigger = navButton.current;
    return () => {
      narrow.removeEventListener("change", close);
      trigger?.focus({ preventScroll: true });
    };
  }, [menu]);
  const [query, search] = React.useState("");
  const [byFolder, setByFolder] = React.useState(true);
  const [sort, setSort] = React.useState("recent");
  React.useEffect(() => {
    listPane.current?.scrollTo(0, 0);
  }, [filter, query, sort, byFolder]);
  const [chat, openChat] = React.useState<SessionSummary>();
  React.useEffect(() => {
    if (!selected && !chat) return;
    const row = listPane.current?.querySelector<HTMLButtonElement>(".party-row[aria-current=true]");
    const group = row?.closest("details");
    if (group) group.open = true;
    row?.scrollIntoView({ block: "nearest" });
  }, [selected, chat]);
  const [residents, showResidents] = React.useState<boolean | SessionSummary>(false);
  const roster = useSessionRoster(shared);
  const { dashboard, refresh: refreshRoster } = roster;
  const [handoff, setHandoff] = React.useState<{ objective: string; folder: string }>();
  const [missions,showMissions] = React.useState("");
  const monitor = useMissionHistory(missions,showMissions,!shared || (mac && !!missions));
  const [teamView, showTeam] = React.useState("");
  const teams = useTeamHistory(!shared || (mac && !!teamView));
  const [startTeam, setStartTeam] = React.useState(false);
  const [newOpen, setNewOpen] = React.useState(false);
  const [cmdOpen, setCmdOpen] = React.useState(false);
  const [now, setNow] = React.useState(0);
  const [refreshing, setRefreshing] = React.useState(false);
  const prev = React.useRef<Map<string, keyof typeof DISPLAY>>(new Map());
  const sharedPrev = React.useRef<Map<string, keyof typeof DISPLAY>>(new Map());
  // A session we just launched; selected as soon as its agent process shows up.
  const awaiting = React.useRef<string | null>(null);

  const lastScan = React.useRef(0);
  const previousSessions = React.useRef<ClientSession[]>([]);
  const loadLocal = React.useCallback(async () => {
    if (shared && !mac) return;
    try {
      const r = await fetch(`/api/sessions?days=${days}`);
      const j = await r.json();
      if (!r.ok) throw Error();
      if (j.scannedAt < lastScan.current) return;
      setLocalUnavailable(false);
      lastScan.current = j.scannedAt;
      const list: ClientSession[] = j.sessions;
      const previous = previousSessions.current;
      previousSessions.current = list;
      // Follow a temporary key only as the same running terminal gains its first transcript.
      setSelected(key => {
        const old = previous.find(s => s.key === key);
        if (!old?.live || old.sessionId || !old.pid) return key;
        const next = list.find(s => s.live && s.pid === old.pid && s.agent === old.agent &&
          s.launchId === old.launchId && s.tty === old.tty && Math.abs(s.startedAt - old.startedAt) < 2000);
        return next?.key ?? null;
      });
      if (j.dex) {
        const next = new Map<string,Partner>();
        for (const p of j.dex as Partner[]) {
          const info = stats(p);
          const before = knownStages.current.get(p.id);
          if (before !== undefined && info.stage > before)
            toast.success(`${info.name} evolved to ${stages[info.stage]}!`, {description: agentInfo(p.agent).label + " · " + p.project.split("/").pop()});
          knownStages.current.set(p.id, info.stage);
          next.set(p.id,p);
        }
        setPartners(next);
      }
      // Let you know when an agent finishes a turn or exits.
      if (prev.current.size) {
        for (const s of list) {
          const before = prev.current.get(s.key);
          const state = displayState(s, j.scannedAt);
          const notify = state === "input" || before === "running" ||
            (before && (state === "error" || state === "done"));
          if (before !== state && notify) {
            const msg = state === "input" && s.approval ? "Approval requested in terminal" :
              state === "done" ? "Turn finished" : DISPLAY[state].label;
            toast(`${agentInfo(s.agent).label}: ${s.title}`, { description: msg });
            if (document.hidden && "Notification" in window && Notification.permission === "granted")
              new Notification(s.title, { body: `${agentInfo(s.agent).label} ${msg}` });
          }
        }
      }
      prev.current = new Map(list.map((s) => [s.key, displayState(s, j.scannedAt)]));
      const w = awaiting.current;
      if (w) {
        const hits = list.filter(s => s.live && s.launchId === w);
        if (hits.length === 1) {
          openChat(undefined);
          setSelected(hits[0].key);
          awaiting.current = null;
        }
      }
      setSessions(list);
      setGhostty(j.ghostty);
      setNow(Date.now());
    } catch {
      setLocalUnavailable(true);
    }
  }, [days, shared, mac]);

  async function load() {
    if (shared) refreshRoster();
    await loadLocal();
  }

  function followLaunch(launchId: string) {
    awaiting.current = launchId;
    setFilter({status:"live", agent:"all"});
    search("");
    setTimeout(loadLocal, 650);
    setTimeout(() => {
      if (awaiting.current !== launchId) return;
      awaiting.current = null;
      toast.error("Couldn’t identify the new session. Check the tab in Ghostty.");
    }, 30_000);
  }

  React.useEffect(() => {
    if (shared && !mac) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      await loadLocal();
      if (!stopped) timer = setTimeout(poll, awaiting.current ? 800 : document.hidden ? 10000 : 2500);
    }
    timer = setTimeout(poll, 0);
    return () => { stopped = true; clearTimeout(timer); };
  }, [loadLocal, shared, mac]);

  React.useEffect(() => {
    if (shared && !mac) return;
    fetch(mac ? "/api/meta?tools=1" : "/api/meta").then((r) => r.json()).then(setMeta).catch(() => {});
    if ("Notification" in window && Notification.permission === "default") Notification.requestPermission();
  }, [shared, mac]);

  React.useEffect(() => {
    if (!mac) return;
    window.addEventListener("focus",loadLocal);
    return () => window.removeEventListener("focus",loadLocal);
  }, [mac, loadLocal]);

  React.useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (dex || teamView || missions || residents || e.defaultPrevented || e.isComposing) return;
      if (e.target instanceof Element && e.target.closest("[role=dialog], [role=listbox], [role=menu]") && !cmdOpen) return;
      if (menu && e.key === "Escape") { toggle(false); return; }
      const typing = (e.target as HTMLElement)?.closest("input, textarea, [contenteditable]");
      if (e.key === "k" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        toggle(false);
        setCmdOpen((o) => !o);
      } else if (e.key === "n" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        toggle(false);
        setNewOpen(true);
      } else if (e.key === "Escape" && !typing && !cmdOpen && !newOpen && !e.defaultPrevented) {
        toggle(false);
        awaiting.current = null;
        openChat(undefined);
        setSelected(null);
      }
    };
    document.addEventListener("keydown", down);
    return () => document.removeEventListener("keydown", down);
  }, [cmdOpen, newOpen, dex, teamView, missions, residents, menu]);

  const [deleting, setDeleting] = React.useState(false);

  async function deleteChat(session: ClientSession) {
    if (deleting) return;
    if (session.sharedTask) {
      if (!window.confirm("Close “" + session.title + "”? You can reopen it from All sessions.")) return;
      setDeleting(true);
      try {
        await changeCard(session.key, "close");
        if (chat?.taskId === session.key) openChat(undefined);
        refreshRoster();
      } catch (error) { toast.error((error as Error).message); }
      finally { setDeleting(false); }
      return;
    }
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
      await loadLocal();
      setDeleting(false);
    }
  }

  React.useEffect(() => {
    for (const p of dashboard?.partners ?? []) {
      const info = stats(p);
      const before = knownStages.current.get("shared:" + p.id);
      if (before !== undefined && info.stage > before)
        toast.success(`${info.name} evolved to ${stages[info.stage]}!`, {description: agentInfo(p.agent).label + " · " + p.project});
      knownStages.current.set("shared:" + p.id, info.stage);
    }
    if (!dashboard) return;
    const next = new Map<string, keyof typeof DISPLAY>();
    for (const row of dashboard.rows) {
      if (row.archived || row.closed) continue;
      const state = row.control !== "agent" || row.status === "approval" || row.status === "blocked" ? "input"
        : row.status === "failed" ? "error" : row.status === "queued" || row.status === "running" ? "running"
        : row.status === "completed" || row.unseen ? "done" : "waiting";
      next.set(row.taskId, state);
      const before = sharedPrev.current.get(row.taskId);
      if (!before || before === state || (state !== "input" && state !== "error" && state !== "done")) continue;
      const title = row.label || (row.general ? row.owner : row.title);
      const description = state === "done" ? "Turn finished" : DISPLAY[state].label;
      toast(title, { description });
      if (document.hidden && "Notification" in window && Notification.permission === "granted")
        new Notification(title, { body: description });
    }
    sharedPrev.current = next;
  }, [dashboard]);
  const cloudPartners = new Map(dashboard?.partners.map(p => [p.id,p]));
  const sharedCards = dashboard ? dashboardChats(dashboard) : [];
  const all = [...sharedCards, ...(sessions ?? [])];
  const updated = Math.max(now, roster.updated);
  const unread = new Set(dashboard?.rows.filter(r => r.unseen && !r.closed).map(r => r.taskId));
  for (const s of sessions ?? []) if (hasUnreadReply(s, read.get(s.key))) unread.add(s.key);
  const reply = dashboard?.rows.find(r => r.taskId === chat?.taskId)?.unseen;
  React.useEffect(() => {
    if (!chat || !reply || residents) return;
    const mark = () => {
      if (document.visibilityState === "visible")
        void changeCard(chat.taskId, "read", undefined, reply).then(refreshRoster).catch(() => {});
    };
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  }, [chat, reply, residents, refreshRoster]);
  function markRead(row: ClientSession) {
    if (!unread.has(row.key) || !row.finishedAt) return;
    const next = new Map([...read].filter(([key]) => all.some(s => s.live && s.key === key)));
    next.set(row.key, row.finishedAt);
    setRead(next);
    try { localStorage.setItem(readKey, JSON.stringify([...next])); }
    catch { /* Keep read markers for this window when storage is unavailable. */ }
  }
  function openSession(key: string) {
    awaiting.current = null;
    const row = all.find(s => s.key === key);
    if (!row) return;
    if (row.sharedTask) {
      const target = roster.rows.find(row => row.taskId === key);
      if (target) {
        setSelected(null);
        openChat(target);
        if (dashboard?.rows.find(r => r.taskId === key)?.closed)
          void changeCard(key, "restore").then(refreshRoster).catch(e => toast.error(e.message));
      }
      return;
    }
    openChat(undefined);
    setSelected(key);
    markRead(row);
  }
  const term = query.trim().toLowerCase();
  const listed = shared ? (dashboard?.rows.filter(row => !row.partnerId && !row.archived) ?? [])
    : roster.rows.filter(row => !row.archived);
  const residentList = listed.filter(row => filter.agent === "all" || row.provider === filter.agent);
  const visibleResidents = residentList.filter(row => matchesSession(row, filter.status) &&
    [row.title, row.project, dashboard?.projects.find(p=>p.folder===row.project)?.name ?? "", row.owner, row.provider].some(value => value.toLowerCase().includes(term)));
  visibleResidents.sort((a, b) => {
    if (sort === "status") return priority[residentCategory(a)] - priority[residentCategory(b)] || b.updatedAt - a.updatedAt;
    return sort === "oldest" ? a.updatedAt - b.updatedAt : b.updatedAt - a.updatedAt;
  });
  const visible = all.filter(
    (s) =>
      (!s.sharedTask || filter.status === "all" || s.live || !s.updatedAt || roster.updated - s.updatedAt < Number(days)*86400000) &&
      (!term || [s.title, s.cwd, s.lastMessage, agentInfo(s.agent).label].some(value => value?.toLowerCase().includes(term))) &&
      (filter.agent === "all" || s.agent === filter.agent) &&
      (filter.status === "all" || (filter.status === "unread" ? unread.has(s.key) :
        filter.status === "live" ? s.live : sessionState(s) === filter.status)),
  );
  visible.sort((a,b) => {
    if (filter.status === "unread" && sort !== "status") {
      return (b.finishedAt! - a.finishedAt!) * (sort === "oldest" ? -1 : 1);
    }
    if (sort === "status") return priority[sessionState(a)] - priority[sessionState(b)] || b.updatedAt - a.updatedAt;
    if (sort === "oldest") return a.updatedAt - b.updatedAt;
    return b.updatedAt - a.updatedAt;
  });
  const count = (pred: (s: ClientSession) => boolean) => all.filter(pred).length;
  const current = sessions?.find(s => s.key === selected) ?? null;

  const statusNav: { id: Filter["status"]; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: "live", label: "Active sessions", icon: CircleDot },
    { id: "running", label: "Running", icon: Loader },
    { id: "input", label: "Needs input", icon: CircleAlert },
    { id: "error", label: "Error", icon: TriangleAlert },
    { id: "unread", label: "Unread replies", icon: Inbox },
    { id: "waiting", label: "Idle", icon: Clock },
    { id: "stopped", label: "Stopped", icon: CirclePause },
    { id: "completed", label: "Completed", icon: CircleCheck },
    { id: "all", label: "All sessions", icon: Layers },
  ];
  const agentsShown = AGENTS.filter((a) => meta.installed.includes(a.id) || all.some((s) => s.agent === a.id) || listed.some(row => row.provider === a.id));
  const statusLabel = statusNav.find((n) => n.id === filter.status)!.label;

  function filterFromSidebar(change: Partial<Filter>) {
    setFilter(current => ({ ...current, ...change }));
    // On tablets the sidebar stays visible while the conversation replaces the list.
    if (window.matchMedia("(width < 64rem)").matches) {
      openChat(undefined);
      setSelected(null);
    }
  }

  function localTool(name: string) {
    toast(name + " runs on your Mac. In the Mac app, choose Deck → Mac tools and local history.");
  }

  if (residents) return (
    <div className="h-dvh overflow-hidden bg-background">
      <Residents cards={shared ? sharedCards : undefined} updated={roster.updated} shared={shared} roster={roster.rows} refreshRoster={roster.refresh} initial={typeof residents === "object" ? residents : undefined} cloud={shared} onClose={() => { showResidents(false); refreshRoster(); }}
        onMission={shared && !mac ? undefined : (objective, folder) => setHandoff({objective, folder:shared ? "" : folder})} />
      {handoff && <Missions initial="new" monitor={monitor} close={() => setHandoff(undefined)}
        installed={meta.installed} folder={handoff.folder} home={meta.home} objective={handoff.objective.slice(0, 8000)} />}
    </div>
  );

  return (
    <div className="deck party flex h-dvh overflow-hidden">
      {menu && <button tabIndex={-1} aria-label="Close navigation" onClick={()=>toggle(false)} className="fixed inset-0 z-20 bg-black/25 md:hidden"/>}
      {/* Sidebar */}
      <aside ref={sidebar} id="workspace-navigation" className={cn("fixed inset-y-0 z-30 w-60 shrink-0 flex-col border-r bg-sidebar text-sidebar-foreground md:static md:flex",menu?"flex":"hidden")}>
        <div className="app-drag brand flex shrink-0 items-center gap-2 px-5 pt-6 text-lg font-semibold tracking-tight text-foreground">
          <DeckLogo/>Agent Deck
          <button className="ml-auto grid size-10 place-items-center md:hidden" aria-label="Dismiss navigation" onClick={() => toggle(false)}><X size={18}/></button>
        </div>
        <div className="px-3 pt-4">
          <button onClick={() => {toggle(false);setCmdOpen(true)}}
            className="commands flex h-10 w-full items-center gap-2 rounded-lg border bg-background px-3 text-sm hover:bg-sidebar-accent">
            <Search className="size-4" /> Commands <kbd className="ml-auto">⌘K</kbd>
          </button>
        </div>
        <nav aria-label="Workspace and filters" onClick={()=>toggle(false)} className="mt-5 flex-1 space-y-5 overflow-y-auto px-3 pb-3">
          <div>
            <p>Workspace</p>
            <NavRow icon={Bot} label="Persistent agents" active={false} onClick={() => showResidents(true)}
              hint="Chat, run routines and coordinate agents across sessions" />
            <NavRow icon={MissionMap} label="Missions" active={!!missions} onClick={()=>shared && !mac ? localTool("Missions") : showMissions("list")}
              count={monitor.waiting+monitor.running}
              dot={monitor.waiting?"bg-amber-400":"bg-emerald-400"} pulse={!!monitor.running&&!monitor.waiting}
              hint={monitor.unavailable?"Mission history unavailable":monitor.waiting+" need attention · "+monitor.running+" running"}/>
            <NavRow icon={Users} label="Team tasks" active={!!teamView}
              count={teams.tasks.filter(t=>runningTeam(t) || t.status==="ready").length}
              onClick={()=>{if (shared && !mac) return localTool("Team tasks"); showTeam("list");void teams.refresh();}}/>
            {shared && !mac ? <NavRow active={false} icon={Inbox} label="Workflow inbox" onClick={() => localTool("Workflow inbox")} /> : <WorkflowInbox lazy={mac}/>}
            <p className="mt-5">Status</p>
            {statusNav.map((n) => {
              const terminals =
                n.id === "unread" ? unread.size : n.id === "all" ? all.length : n.id === "live" ? count((s) => s.live) : count((s) => sessionState(s) === n.id);
              const c = terminals + listed.filter(row => matchesSession(row, n.id)).length;
              return (
                <NavRow
                  key={n.id}
                  active={filter.status === n.id}
                  onClick={() => filterFromSidebar({ status: n.id })}
                  icon={n.icon}
                  label={n.label}
                  count={c}
                  hint={n.id === "unread" ? "Live chats with a reply you haven’t opened" : undefined}
                  dot={n.id === "unread" ? "bg-emerald-500" : n.id !== "all" && n.id !== "live" ? DISPLAY[n.id].dot : undefined}
                  pulse={n.id === "running" && c > 0}
                />
              );
            })}
          </div>
          <div>
            <p>Agents</p>
            <NavRow
              active={filter.agent === "all"}
              onClick={() => filterFromSidebar({ agent: "all" })}
              icon={Bot}
              label="All agents"
              count={all.length + listed.length}
            />
            {agentsShown.map((a) => (
              <NavRow
                key={a.id}
                active={filter.agent === a.id}
                onClick={() => filterFromSidebar({ agent: a.id })}
                label={a.label}
                count={count((s) => s.agent === a.id) + listed.filter(row => row.provider === a.id).length}
                badge={<AgentMark agent={a.id} />}
              />
            ))}
          </div>
        </nav>

        <div className="space-y-2 border-t border-sidebar-border p-3">
          {mac && ghostty && <button type="button" title="Open Mac tools and local history" onClick={()=>void desktop()?.openLocal?.()}><GhosttyState state={ghostty} /></button>}
          {shared ? <p className="flex items-center gap-2 px-1 text-xs text-muted-foreground" role="status">
            <span className={cn("size-2 rounded-full", !roster.unavailable && dashboard?.online ? "bg-emerald-400" : "bg-amber-400")} />
            {roster.unavailable ? "Reconnecting…" : !dashboard ? "Connecting…" : dashboard.online ? "Cloud online" : "Worker offline"}
          </p> : <GhosttyState state={ghostty} />}
          <div className="flex items-center gap-2">
            <Select value={days} onValueChange={setDays}>
              <SelectTrigger aria-label="Session history" size="sm" className="h-8 flex-1 text-xs">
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
      <main inert={menu} className="flex min-w-0 flex-1">
        <div className={cn("roster flex min-w-0 flex-1 flex-col", (current || chat) && "hidden lg:flex")}>
          <header className="app-drag skyline flex shrink-0 items-center gap-3">
            <button className="app-no-drag grid size-10 place-items-center rounded-lg hover:bg-muted md:hidden" ref={navButton} aria-label="Navigation" aria-expanded={menu} aria-controls="workspace-navigation" onClick={()=>toggle(true)}><PanelLeft size={19}/></button>
            <h1>
              <span className="truncate">{statusLabel}</span>
              <span className="session-count">{visible.length + visibleResidents.length}</span>
            </h1>
            <div className="app-no-drag ml-auto flex items-center gap-2">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Refresh" className="refresh"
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
              <button className="dex-open" aria-label="Companion Dex" title="Companion Dex" onClick={() => openDex((chat ? sharedCards.find(s => s.key === chat.taskId) : current)?.partnerId ?? "all", shared && !current)}>
                <BookOpen size={16}/><span>Companion Dex</span>
              </button>
              <Button className="start-session" title="New task (⌘N or Ctrl+N)" onClick={() => setNewOpen(true)}>
                <Plus className="size-4" />
                New task
              </Button>
            </div>
          </header>

          <div className="party-tools">
            <label className="session-search">
              <Search size={16}/>
              <input aria-label="Filter sessions" type="search" value={query} placeholder="Search sessions"
                onChange={e => search(e.target.value)}
                onKeyDown={e => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === "Escape" && query) {
                    e.preventDefault();
                    search("");
                    return;
                  }
                  if (e.key !== "Enter" && e.key !== "ArrowDown") return;
                  const first = listPane.current?.querySelector<HTMLButtonElement>(visibleRowSelector);
                  if (e.key === "Enter") first?.click();
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    first?.focus();
                  }
                }}/>
            </label>
            <label className="session-sort" data-active={sort !== "recent"} title={`Sort by ${sort}`}>
              <ArrowDownUp size={15}/>
              <select value={sort} aria-label="Sort sessions" onChange={e => setSort(e.target.value)}>
                <option value="recent">Recent</option>
                <option value="oldest">Oldest</option>
                <option value="status">Status</option>
              </select>
            </label>
            {filter.status === "live" && (
              <div className="session-view" role="group" aria-label="Active session view">
                <button aria-label="Folders" title="Group by folder" aria-pressed={byFolder} onClick={() => setByFolder(true)}><Folder size={15}/><span>Folders</span></button>
                <button aria-label="All" title="Show a single list" aria-pressed={!byFolder} onClick={() => setByFolder(false)}><List size={15}/><span>All</span></button>
              </div>
            )}
          </div>
          {filter.agent !== "all" && (
            <button className="agent-filter" onClick={() => setFilter(f => ({ ...f, agent: "all" }))}
              aria-label={`Clear ${agentInfo(filter.agent).label} filter`}>
              {agentInfo(filter.agent).label}<X size={13} />
            </button>
          )}
          <div ref={listPane} className="party-scroll flex-1 overflow-y-auto" onKeyDown={e => {
            if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
            const rows = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>(visibleRowSelector));
            const index = rows.indexOf(e.target as HTMLButtonElement);
            if (index < 0) return;
            e.preventDefault();
            if (index === 0 && e.key === "ArrowUp") {
              e.currentTarget.closest(".roster")?.querySelector<HTMLInputElement>(".session-search input")?.focus();
            } else {
              rows[index + (e.key === "ArrowUp" ? -1 : 1)]?.focus();
            }
          }}>
            <div>
              {localUnavailable && <p role="status" className="mb-2 rounded-lg bg-muted p-3 text-sm text-muted-foreground">Local sessions unavailable. Retrying…</p>}
              {roster.unavailable && <p role="status" className="mb-2 rounded-lg bg-muted p-3 text-sm text-muted-foreground">Agent sessions unavailable. Retrying…</p>}
              <ResidentRows rows={visibleResidents} open={showResidents} projects={dashboard?.projects} />
              {(shared ? !dashboard && !sessions?.length : sessions === null) ? (
                <div role="status" className="space-y-2">
                  <span className="sr-only">Loading sessions</span>
                  {Array.from({ length: 4 }, (_, i) => (
                    <div key={i} className="flex h-16 items-center gap-4 px-3">
                      <Skeleton className="size-10 rounded-full" />
                      <div className="flex-1 space-y-2"><Skeleton className="h-3 w-1/3"/><Skeleton className="h-3 w-2/3"/></div>
                    </div>
                  ))}
                </div>
              ) : visible.length === 0 && !visibleResidents.length ? (
                <div className="session-empty">
                  {term ? <Search size={28} /> : <CompanionScene />}
                  <h2>{term ? "No matching sessions" : filter.status === "unread" ? "You’re caught up" :
                    filter.status === "live" ? "No active sessions" : "No sessions here"}</h2>
                  {term ? <Button variant="outline" onClick={() => search("")}>Clear search</Button> :
                    filter.agent !== "all" || (filter.status !== "live" && filter.status !== "all") ?
                      <Button variant="outline" onClick={() => setFilter({status: "live", agent: "all"})}>View active sessions</Button> :
                      <>
                        <p>Start a task to follow its progress and reply here.</p>
                        <Button onClick={() => setNewOpen(true)}><Plus />Start a task</Button>
                      </>}
                </div>
              ) : (
                visible.length > 0 && <SessionList
                  shared={shared}
                  partners={partners}
                  cloudPartners={cloudPartners}
                  onProfile={openDex}
                  sessions={visible}
                  unread={unread}
                  grouped={filter.status === "live" && byFolder}
                  searching={!!term}
                  selected={chat?.taskId ?? selected}
                  onSelect={openSession}
                  onDeleteChat={deleteChat}
                  refresh={load}
                  deleting={deleting}
                  now={updated}
                  home={meta.home}
                />
              )}
            </div>
          </div>
        </div>

        {shared && chat && (
          <div className="flex w-full min-w-0 flex-col border-l lg:w-[52%] lg:max-w-3xl lg:shrink-0">
            <Residents cards={sharedCards} updated={roster.updated} key={chat.taskId} embedded shared cloud initial={chat} roster={roster.rows}
              refreshRoster={refreshRoster} onClose={() => { openChat(undefined); refreshRoster(); }} />
          </div>
        )}
        {current && (
          <SessionDetail
            key={localViewKey(current)}
            session={current}
            onRead={() => markRead(current)}
            home={meta.home}
            now={now}
            onClose={() => setSelected(null)}
            onChanged={loadLocal}
          />
        )}
      </main>

      {dex && <CompanionDex selected={dex} select={showDex} partners={sharedDex ? dashboard?.partners ?? [] : [...partners.values()]} reload={load} shared={sharedDex}/>}
      <CommandMenu
        now={updated}
        open={cmdOpen}
        onOpenChange={setCmdOpen}
        sessions={all}
        onAgents={() => showResidents(true)}
        onSelect={openSession}
        onNew={() => setNewOpen(true)}
        onFilter={(status) => {
          openChat(undefined);
          setSelected(null);
          setFilter((f) => ({ ...f, status }));
        }}
      />
      {missions && <Missions initial={missions} monitor={monitor} close={()=>showMissions("")} installed={meta.installed} folder={current?.cwd??meta.recentDirs[0]} home={meta.home}/>}
      {teamView && <TeamTasks history={teams} selected={teamView} select={showTeam}
        create={()=>{showTeam("");setStartTeam(true);setNewOpen(true);}}/>}
      {shared ? newOpen && <SharedTask defaultAgent={filter.agent !== "all" ? filter.agent : undefined} dashboard={dashboard} refresh={refreshRoster}
        local={mac ? meta : undefined} startTeam={startTeam} onTeam={id => { showTeam(id); void teams.refresh(); }}
        close={() => { setNewOpen(false); setStartTeam(false); }}
        onLaunched={followLaunch}
        open={row => { awaiting.current = null; setSelected(null); setNewOpen(false); setStartTeam(false); openChat(row); }} /> : <NewSessionDialog
        key={newOpen ? "open" : "closed"}
        open={newOpen}
        onOpenChange={open=>{setNewOpen(open);if (!open) setStartTeam(false);}}
        startTeam={startTeam}
        onTeam={id=>{showTeam(id);void teams.refresh();}}
        installed={meta.installed}
        recentDirs={meta.recentDirs}
        sessions={all}
        initialFolder={current?.cwd}
        home={meta.home}
        defaultAgent={filter.agent !== "all" ? filter.agent : undefined}
        onLaunched={followLaunch}
      />}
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
  hint,
}: {
  active: boolean;
  onClick: () => void;
  icon?: React.ComponentType<{ className?: string }>;
  label: string;
  count?: number;
  dot?: string;
  pulse?: boolean;
  badge?: React.ReactNode;
  hint?: string;
}) {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      title={hint}
      className={cn(
        "flex h-10 w-full items-center gap-3 rounded-xl px-3 text-sm transition-colors duration-150 hover:bg-sidebar-accent",
        active && "bg-sidebar-accent font-semibold text-sidebar-accent-foreground",
      )}
    >
      {badge ?? (Icon && <Icon className="size-4" />)}
      <span className="truncate">{label}</span>
      <span className="ml-auto flex items-center gap-1.5">
        {dot && !!count && <span className={cn("size-1.5 rounded-full", dot, pulse && "animate-pulse")} />}
        {count !== undefined && <span className="text-xs tabular-nums text-muted-foreground">{count}</span>}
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

export function StatusPill({ status }: { status: keyof typeof DISPLAY }) {
  const s = DISPLAY[status];
  const Icon = STATUS_ICONS[status];
  return (
    <Tag color={s.color} className="gap-1">
      <Icon className={cn("size-3", status === "running" && "animate-spin [animation-duration:2.5s]")} />
      {s.label}
    </Tag>
  );
}

function SessionList({
  shared: sharedWindow, partners, cloudPartners, onProfile, grouped, searching, unread,
  sessions,
  selected,
  onSelect,
  onDeleteChat,
  refresh,
  deleting,
  now,
  home,
}: {
  shared: boolean;
  unread: Set<string>;
  grouped: boolean;
  searching: boolean;
  partners: Map<string,Partner>;
  cloudPartners: Map<string,Partner>;
  onProfile: (id:string, shared:boolean) => void;
  sessions: ClientSession[];
  selected: string | null;
  onSelect: (k: string) => void;
  deleting: boolean;
  refresh: () => void;
  onDeleteChat: (session: ClientSession) => void;
  now: number;
  home: string;
}) {
  function renderSession(s: ClientSession) {
    const isUnread = unread.has(s.key);
    const state = isUnread ? "done" : displayState(s, now);
    const shared = !!s.sharedTask;
    const partner = s.partnerId && (shared ? cloudPartners : partners).get(s.partnerId);
    const info = partner && stats(partner);
    return (
      <div key={s.key} className="party-card" data-selected={selected === s.key}>
        {partner && info && <button className="profile-trigger" aria-label={`View ${info.name} in Companion Dex`} onClick={()=>onProfile(partner.id,shared)}>
          <Companion id={s.key} active={state === "running"} partner={partner}/>
          <progress aria-label="Evolution progress" value={info.progress} max={1}/>
        </button>}
        <button className="party-row" data-session-key={s.key} aria-current={selected === s.key} onClick={() => onSelect(s.key)} title={s.title}>
          {!partner && <Companion id={s.key} active={state === "running"}/>}
          <span className="task">
            <strong>
              {unread.has(s.key) && <span className="mr-2 inline-block size-2 rounded-full bg-emerald-500" title="Unread reply"><span className="sr-only">Unread reply </span></span>}
              {sharedWindow && !shared && <span className="mr-1.5 text-xs text-muted-foreground">Local</span>}
              {s.title}
            </strong>
            {state === "input" && s.approval ? <span className="approval" title={s.approval}>Approval requested · {s.approval}</span> :
              <span>{s.lastRole === "user" && s.lastMessage ? "You: " : ""}{s.lastMessage || shortPath(s.cwd,home)}</span>}
          </span>
          <span className="project" title={shortPath(s.cwd,home)}>
            <strong>{agentInfo(s.agent).label}</strong>
            {!shared && s.live && !s.terminalId && <span className="unlinked" title="Not matched to a Ghostty tab">{s.tty || "Unlinked"}</span>}
            <span><Folder size={12}/>{(shared ? s.cwd : s.cwd?.split("/").pop()) || "—"}</span>
          </span>
          <span className="condition" data-state={state} title={isUnread ? "Open chat to read and reply" : DISPLAY[state].hint}>
            <span>{isUnread ? "Unread" : DISPLAY[state].label}</span>
            <small title={isUnread && s.finishedAt ? new Date(s.finishedAt).toLocaleString() : undefined}>{ago(isUnread && s.finishedAt ? s.finishedAt : s.updatedAt, now)}</small>
            <ContextMeter value={s.context} shared={shared}/>
          </span>
        </button>
        <div className="row-actions">
          {shared ? <RenameSession title={s.title} save={async name => {
            await changeCard(s.key,"rename",name); await refresh();
          }} /> : <RenameChat session={s} refresh={refresh} />}
          {(!shared || s.live) &&
          <Button
            variant="ghost"
            size="icon-sm"
            className="size-7 shrink-0"
            aria-label={`${shared ? "Close" : "Delete"} chat: ${s.title}`}
            title={shared ? "Close chat" : "Delete chat"}
            disabled={deleting}
            onClick={() => onDeleteChat(s)}
          >
            <Trash2 className="size-4" />
          </Button>}
        </div>
      </div>
    );
  }

  const folders = new Map<string, ClientSession[]>();
  if (grouped) {
    for (const session of sessions) {
      const path = session.cwd?.replace(/\/+$/, "") || (session.cwd ? "/" : "");
      const group = folders.get(path);
      if (group) group.push(session);
      else folders.set(path, [session]);
    }
  }
  const name = (path: string) => (folders.get(path)?.[0].sharedTask ? path : path.split("/").pop()) || path || "Unknown folder";
  const groups = [...folders].sort(([a], [b]) => name(a).localeCompare(name(b)) || a.localeCompare(b));

  return (
    <div className={grouped ? "party-list" : "party-list session-group"}>
      {grouped ? groups.map(([path, rows]) => (
        <details className="session-folder" key={`${searching}-${path}`} open>
          <summary title={path}>
            <ChevronRight size={15}/><Folder size={16}/>
            <strong className="truncate">{name(path)}</strong>
            {rows.some(row => unread.has(row.key)) && <span className="size-2 rounded-full bg-emerald-500" title="Unread replies" />}
            <span className="session-count">{rows.length}</span>
            {!rows[0].sharedTask && <small className="truncate">{shortPath(path, home)}</small>}
          </summary>
          <div className="session-group">{rows.map(renderSession)}</div>
        </details>
      )) : sessions.map(renderSession)}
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

