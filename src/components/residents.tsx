"use client";

import { deckFetch } from "@/lib/client";
import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  Activity, ArrowLeft, ArrowUp, BookOpen, Bot, CalendarClock, ChevronLeft,
  ChevronsRight, Cloud, Copy, Cpu, Folder, Laptop, ListChecks, Map as MissionIcon, MessageSquare,
  Pause, Play, Globe, FlaskConical, Wrench, Plus, RotateCcw, Settings2, Square, Terminal, Users,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { toast } from "sonner";
import type { Action, Profile, Provider, Resident, Room, RuntimeSettings, Save, SessionSummary, Snapshot, Task, Turn } from "@/lib/residents";
import { desktop, type ClientSession } from "@/lib/client";
import type { ChatItem } from "@/lib/types";
import { GhosttyButton, SessionDetail } from "./session-detail";
import { InterruptedWrite } from "./interrupted-write";
import { SharedDelivery } from "./shared-delivery";
import { CheckoutStatus, HostChoice, TaskHost, hostStatus } from "./execution-host";
import type { Execution } from "@/lib/residents";
import { changeCard } from "./shared-deck";
import { cn } from "@/lib/utils";
import { ConsoleLog, LiveStep } from "./resident-console";
import { TaskHistory, TaskLinks, working } from "./resident-history";
import { Companion } from "./party";
import { DelegationBar, HostPicker } from "./resident-delegation";
import { canSend, SessionBar, tabController } from "./resident-sessions";
import { NewProject, ProjectSelect, openProject } from "./shared-sidebar";
import { ProjectBar } from "./resident-projects";
import { TaskLocation } from "./resident-location";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { CommandInbox, PermissionFields, ProjectTrust, restricted, WriteReview, type Review } from "./resident-permissions";
import { SkillPicker } from "./resident-skill-picker";
import { PRReview, PRResult, type PRRequest } from "./resident-pr";
import { conversationIntent, isContinuation, routingContext, suggestPR, teamRequest } from "../../scripts/resident-routing.mjs";
import { describeRoute, previewRoutes, providers, RateReply, RouteBar, RunDetails } from "./resident-routing";
import { NativeSession, ProjectFacts, Remember, TaskBar } from "./resident-tasks";
import { Tag } from "./tag";
import { Button } from "./ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { Skeleton } from "./ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs";
import { Textarea } from "./ui/textarea";

type Props = {
  cards?: ClientSession[]; updated?: number;
  shared?: boolean;
  embedded?: boolean;
  initial?: SessionSummary;
  roster?: SessionSummary[];
  refreshRoster?: () => void;
  cloud: boolean;
  onClose: () => void;
  onMission?: (objective: string, folder: string) => void;
};
type Panel = "profile" | "memory" | "routine";
type Jump = (turn: Turn) => void;
type Editor = { group: true } | { group: false; agent?: Resident; project?: string | null; tab: Panel; jump?: Jump };

const defaults: Profile = {
  permissions: restricted, runner: "exec",
  name: "", instructions: "", provider: "codex", folder: "", model: "",
  memory: "", routine: "", intervalMinutes: 0, dailyLimit: null,
};
const time = (ms: number) => new Date(ms).toLocaleString(undefined, {
  month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
});
const pending = (turn: Pick<Turn, "status">) => turn.status === "running" || turn.status === "queued";
const describe = (error: unknown) => error instanceof Error ? error.message : "Could not reach Agent Deck.";

function holdReason(agent: Resident, short = false) {
  if (agent.paused) return "Paused";
  if (agent.dailyLimit !== null && agent.runsToday >= agent.dailyLimit) return "Daily limit reached";
  if (agent.providerLimitedUntil) return short ? "Provider limit" :
    providers[agent.provider] + " quota · waiting until " + time(agent.providerLimitedUntil);
  return "";
}

async function request<T>(thread: string, operation?: Action, project?: string): Promise<T> {
  const query = new URLSearchParams({ thread });
  if (project) query.set("project", project);
  const res = await deckFetch("/api/residents?" + query, {
    headers: { "x-agent-deck": "1", "x-deck-controller": tabController(), "content-type": "application/json" },
    cache: "no-store",
    ...(operation && { method: "POST", body: JSON.stringify(operation) }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Agent request failed.");
  return data;
}

function Field({ name, title, children, hint }: {
  name: string; title: string; children: ReactNode; hint?: string;
}) {
  return <div className="grid min-w-0 gap-1.5">
    <Label className="text-sm" htmlFor={name}>{title}</Label>
    {children}
    {hint && <p className="text-xs leading-relaxed text-muted-foreground">{hint}</p>}
  </div>;
}

function RuntimeForm({ settings, save, busy }: { settings: RuntimeSettings; save: Save; busy: boolean }) {
  const [value, setValue] = useState(settings);
  return <form className="grid gap-5" onSubmit={event => {
    event.preventDefault();
    void save({ action: "settings", settings: value });
  }}>
    <DialogHeader>
      <DialogTitle>Runtime settings</DialogTitle>
      <DialogDescription>Set host capacity and provider policy. CLI and model defaults apply to new agents.</DialogDescription>
    </DialogHeader>
    <Field name="default-cli" title="Default CLI">
      <Select value={value.provider} onValueChange={provider => setValue({ ...value, provider: provider as RuntimeSettings["provider"], model: "" })}>
        <SelectTrigger id="default-cli" className="w-full"><SelectValue /></SelectTrigger>
        <SelectContent position="popper">
          <SelectItem value="codex">Codex</SelectItem>
          <SelectItem value="claude">Claude Code</SelectItem>
        </SelectContent>
      </Select>
    </Field>
    <Field name="default-model" title="Default model ID" hint={value.provider === "codex"
      ? "Leave blank to use the personal model when available in Personal mode, or the CLI default."
      : "Leave blank for the CLI default."}>
      <Input id="default-model" value={value.model} placeholder="Optional" maxLength={100}
        onChange={e => setValue({ ...value, model: e.target.value.trim() })} />
    </Field>
    <Field name="max-concurrent" title="Maximum concurrent runs"
      hint="Shared by all agents on this host. Low memory can delay new runs. Lowering this limit lets active runs finish.">
      <Select value={String(value.maxConcurrent)} onValueChange={count => setValue({ ...value, maxConcurrent: Number(count) })}>
        <SelectTrigger id="max-concurrent" className="w-24"><SelectValue /></SelectTrigger>
        <SelectContent position="popper">
          {Array.from({ length: 10 }, (_, i) => <SelectItem value={String(i + 1)} key={i}>{i + 1}</SelectItem>)}
        </SelectContent>
      </Select>
    </Field>
    <div className="space-y-2">
      <label className="flex items-center gap-2 font-medium">
        <input type="checkbox" className="size-4 accent-primary" checked={value.cliOnly}
          onChange={e => setValue({ ...value, cliOnly: e.target.checked })} />CLI only
      </label>
      <p className="text-xs leading-relaxed text-muted-foreground">
        Blocks direct API calls for all persistent agents here, including group replies and routines.
        CLIs still use their configured accounts and quotas. Turning this off allows manual API selection.
      </p>
    </div>
    <DialogFooter><Button type="submit" disabled={busy}>Save settings</Button></DialogFooter>
  </form>;
}

function localDefaults(personal: Snapshot["personal"], provider: Provider): Pick<Profile, "runner" | "permissions"> {
  if (!personal || provider !== "codex") return { runner: "exec", permissions: restricted };
  return {
    runner: personal.mac ? "native" : "exec",
    permissions: { ...restricted, config: "personal", files: personal.mac ? "write" : "read" },
  };
}

function AgentForm({ routing, paired, defaultEdits, sharedFolder, personal, agent, initial, cloud, save, busy, settings, facts, secondary }: {
  routing?: boolean; paired: boolean; defaultEdits?: boolean; sharedFolder?: string;
  secondary: boolean;
  settings: RuntimeSettings;
  personal: Snapshot["personal"];
  facts?: ReactNode;
  agent?: Resident; initial: Panel; cloud: boolean; save: Save; busy: boolean;
}) {
  const [tab, setTab] = useState<string>(initial);
  const [execution,setExecution]=useState<Execution>();
  const creation=useRef<{payload:string; id:string} | null>(null);
  const [profile, setProfile] = useState<Profile>(() => {
    if (!agent) return { ...defaults, folder: sharedFolder ?? "", provider: settings.provider, model: settings.model,
      ...localDefaults(personal, settings.provider) };
    const { name, provider, model, instructions, folder, memory, routine, intervalMinutes, dailyLimit } = agent;
    return { name, provider, model, instructions, folder, memory, routine, intervalMinutes, dailyLimit, runner: agent.runner, permissions: agent.permissions };
  });
  const change = (patch: Partial<Profile>) => setProfile(old => ({ ...old, ...patch }));
  const compatible = profile.provider === "compatible";
  const enabled = profile.intervalMinutes !== 0;
  const validModel = profile.model ? /^[a-z0-9][a-z0-9._:/@+-]{0,99}$/i.test(profile.model) : !compatible;
  const validLimit = profile.dailyLimit === null ||
    (Number.isInteger(profile.dailyLimit) && profile.dailyLimit >= 1 && profile.dailyLimit <= 100);
  const validInterval = Number.isInteger(profile.intervalMinutes) && profile.intervalMinutes >= 15 && profile.intervalMinutes <= 525600;
  const invalidMcp = profile.permissions.mcp === "inherit" && (!profile.permissions.servers.length ||
    profile.permissions.servers.some(server => !personal?.servers.includes(server)));
  const invalid = (routing && !agent && (!execution || (execution==="local" && !paired))) || !profile.name.trim() || !validModel || !validLimit || invalidMcp ? "profile" :
    enabled && (!validInterval || !profile.routine.trim()) ? "routine" : "";
  return <form className="grid min-w-0 gap-4" onSubmit={e => {
    e.preventDefault();
    if (invalid) return setTab(invalid);
    const payload=JSON.stringify([profile,execution]);
    if (creation.current?.payload!==payload) creation.current={payload,id:crypto.randomUUID()};
    void save(agent ? { action: "edit", id: agent.id, profile,
      expectedRoute: { folder: agent.folder, provider: agent.provider, model: agent.model, runner: agent.runner, permissions: agent.permissions } } : { action: "create", profile, execution, requestId:creation.current.id });
  }}>
    <DialogHeader>
      <DialogTitle>{agent ? "Agent settings" : "New agent"}</DialogTitle>
      <DialogDescription className="break-words">
        {agent ? agent.name : "Give your agent a role, a model and a workspace."}
      </DialogDescription>
    </DialogHeader>
    <Tabs className="min-w-0 gap-4" value={tab} onValueChange={setTab}>
      <TabsList className="w-full" aria-label="Agent settings">
        <TabsTrigger value="profile">Profile</TabsTrigger>
        <TabsTrigger value="memory">Memory</TabsTrigger>
        {!secondary && <TabsTrigger value="routine">Routine</TabsTrigger>}
      </TabsList>
      <TabsContent value="profile" className="min-w-0 space-y-4">
        {routing && !agent && <HostChoice value={execution} available={paired} change={setExecution} busy={busy}/>}
        <Field name="agent-name" title="Name">
          <Input id="agent-name" placeholder="Atlas" required maxLength={64} value={profile.name}
            onChange={e => change({ name: e.target.value })} />
        </Field>
        <Field name="agent-role" title="Instructions" hint="These instructions apply across all projects and groups.">
          <Textarea id="agent-role" className="max-h-48" maxLength={16000}
            placeholder="Review changes, flag risks and suggest tests. Keep summaries short."
            value={profile.instructions} onChange={e => change({ instructions: e.target.value })} />
        </Field>
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          <Field name="agent-provider" title="Provider">
            <Select value={profile.provider} onValueChange={provider => change({ provider: provider as Provider, model: "",
              ...localDefaults(agent ? null : personal, provider as Provider) })}>
              <SelectTrigger id="agent-provider" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent position="popper">
                {Object.entries(providers).map(([id, label]) => <SelectItem disabled={settings.cliOnly && id === "compatible"} value={id} key={id}>{label}</SelectItem>)}
              </SelectContent>
            </Select>
          </Field>
          <Field name="agent-model" title="Model ID">
            <Input id="agent-model" className="font-mono md:text-xs" spellCheck={false} maxLength={100}
              value={profile.model} placeholder={compatible ? "Required" : profile.runner === "native" ? "Account model" : "CLI default"}
              required={compatible} aria-invalid={!validModel && !!profile.model}
              onChange={e => change({ model: e.target.value.trim() })} />
          </Field>
        </div>
        {!validModel && !!profile.model && <p role="alert" className="text-xs text-destructive">Enter a valid model ID without spaces.</p>}
        {profile.provider === "codex" && <Field name="agent-runner" title="Codex sessions"
          hint={!personal ? "Native sessions are available for local direct tasks only."
            : profile.runner === "native"
              ? "Direct tasks keep their own thread. Groups, helpers and routines stay read only."
              : "Run one turn at a time with a fresh CLI process, the saved checkpoint and recent task history."}>
          <Select value={profile.runner} disabled={!personal} onValueChange={value => change({ runner: value as Profile["runner"] })}>
            <SelectTrigger id="agent-runner" className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value="exec">Fresh CLI</SelectItem>
              <SelectItem value="native">Native session</SelectItem>
            </SelectContent>
          </Select>
        </Field>}
        {agent && profile.provider !== agent.provider && <p className="text-xs leading-relaxed text-muted-foreground">
          Future runs will send saved notes, project facts and recent task context to the new provider.
          {agent.projects.length > 1 && " Changing provider removes access to additional projects."}
        </p>}
        {agent && agent.folder !== profile.folder && <p className="text-xs leading-relaxed text-muted-foreground">
          Changing the primary folder removes access to additional projects. Saved notes follow the new primary. Switch back to reopen the original tasks, messages and facts.
        </p>}
        {settings.cliOnly && <p className="text-xs text-muted-foreground">CLI only is enabled in Runtime settings.</p>}
        {compatible ? <p className="text-xs leading-relaxed text-muted-foreground">
          Chat only. API calls may be billed separately. Set <code>DECK_MODEL_URL</code> to the API base URL, including /v1, on the host.
          Set <code>DECK_MODEL_KEY</code> there if required.
        </p> : cloud ? <p className="text-xs text-muted-foreground">
          {execution==="local" ? "Runs in the approved Mac folder. Review each edit request." : sharedFolder ? defaultEdits && profile.provider==="codex" ? "Direct chats can edit the selected project. Uncheck Allow edits for a read-only message." : "Project files stay on your private server. Review edits before each run." : "Runs read-only in the configured server workspace. Sign in to the CLI on that host."}
        </p> : <Field name="agent-folder" title="Trusted workspace"
          hint="This is the primary project. Leave blank for a dedicated folder. Sign in to the CLI on this host.">
          <div className="flex gap-2">
            <Input id="agent-folder" spellCheck={false} placeholder="Absolute path (optional)"
              value={profile.folder} onChange={e => change({ folder: e.target.value })} />
            {desktop() && <Button variant="outline" type="button" onClick={async () => {
              const folder = await desktop()?.pickFolder(profile.folder || "~");
              if (folder) change({ folder });
            }}>Browse</Button>}
          </div>
        </Field>}
        {profile.provider === "codex" && <PermissionFields defaultEdits={defaultEdits} shared={!!sharedFolder} value={profile.permissions} personal={personal}
          change={permissions => change({ permissions })} />}
        <div className="space-y-2">
          <div className="flex items-center gap-3">
            <label className="flex cursor-pointer items-center gap-2 font-medium">
              <input type="checkbox" className="size-4 accent-primary" checked={profile.dailyLimit !== null}
                onChange={e => change({ dailyLimit: e.target.checked ? agent?.dailyLimit ?? 10 : null })} />
              Daily run limit
            </label>
            {profile.dailyLimit !== null && <Input aria-label="Runs per UTC day" className="w-24"
              type="number" min={1} max={100} required aria-invalid={!validLimit}
              value={profile.dailyLimit || ""} onChange={e => change({ dailyLimit: Number(e.target.value) })} />}
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">{profile.dailyLimit === null
            ? "No daily cap in Agent Deck. Each run can use provider quota."
            : "1–100 attempts per UTC day, including group replies, retries and routines. Costs can vary."}</p>
        </div>
      </TabsContent>
      <TabsContent value="memory" className="min-w-0">
        {secondary ? <p className="text-xs text-muted-foreground">Saved notes and routines apply only to the primary project.</p> :
        <Field name="agent-memory" title="Saved notes" hint="These notes apply to direct chats and routines in the primary project. Keep secrets out. Group chats omit notes and facts.">
          <Textarea id="agent-memory" className="min-h-48 max-h-80" maxLength={16000}
            placeholder="Preferences, project decisions and details to remember across runs…"
            value={profile.memory} onChange={e => change({ memory: e.target.value })} />
        </Field>}
        {facts}
      </TabsContent>
      <TabsContent value="routine" className="min-w-0 space-y-4">
        <label className="flex cursor-pointer items-center gap-2 font-medium">
          <input type="checkbox" checked={enabled} className="size-4 accent-primary"
            onChange={e => change({ intervalMinutes: e.target.checked ? agent?.intervalMinutes || 1440 : 0 })} />
          Run on a schedule
        </label>
        {agent?.nextRun && agent.intervalMinutes === profile.intervalMinutes && agent.routine === profile.routine &&
          <p className="text-xs text-muted-foreground">{agent.paused ? "Paused" : "Next scheduled run · " + time(agent.nextRun)}</p>}
        {enabled && <Field name="agent-interval" title="Repeat every" hint="Minimum 15 minutes. Each run uses provider quota.">
          <div className="flex items-center gap-2">
            <Input id="agent-interval" className="w-28" type="number" min={15} max={525600} required
              value={Number.isNaN(profile.intervalMinutes) ? "" : profile.intervalMinutes}
              onChange={e => {
                const value = e.target.valueAsNumber;
                change({ intervalMinutes: value || Number.NaN });
              }} />
            minutes
          </div>
        </Field>}
        <Field name="agent-routine" title="Routine prompt" hint="Results appear in General. Scheduled work requires a running host and worker.">
          <Textarea id="agent-routine" className="min-h-32 max-h-60" required={enabled} maxLength={4000}
            placeholder="Summarize recent commits, highlight risky changes and recommend the next check."
            value={profile.routine} onChange={e => change({ routine: e.target.value })} />
        </Field>
      </TabsContent>
    </Tabs>
    {invalid && invalid !== tab && <button type="button" className="text-left text-xs text-primary underline" onClick={() => setTab(invalid)}>
      Complete the {invalid} settings to save
    </button>}
    <DialogFooter>
      <Button type="submit" disabled={busy || !!invalid}>{agent ? "Save changes" : "Create agent"}</Button>
    </DialogFooter>
  </form>;
}

function GroupForm({ agents, save, busy }: { agents: Resident[]; save: Save; busy: boolean }) {
  const [name, rename] = useState("");
  const [members, setMembers] = useState<string[]>([]);
  return <form className="grid min-w-0 gap-4" onSubmit={e => {
    e.preventDefault();
    void save({ action: "group", name, members });
  }}>
    <DialogHeader>
      <DialogTitle>New group</DialogTitle>
      <DialogDescription>Pick 2–8 agents in reply order. Each answers once per message and sees earlier replies.</DialogDescription>
    </DialogHeader>
    <Field name="agent-group" title="Group name">
      <Input id="agent-group" required maxLength={64} placeholder="Engineering review" value={name} onChange={e => rename(e.target.value)} />
    </Field>
    <fieldset className="min-w-0">
      <legend className="mb-2 font-medium">Members</legend>
      {agents.map(a => {
        const index = members.indexOf(a.id);
        return <label key={a.id} className="flex min-w-0 cursor-pointer items-center gap-3 rounded-md p-2 hover:bg-muted">
          <input type="checkbox" checked={index >= 0} disabled={index < 0 && members.length >= 8}
            className="size-4 accent-primary" onChange={e => setMembers(e.target.checked
              ? [...members, a.id] : members.filter(id => id !== a.id))} />
          <span className="min-w-0 flex-1 truncate">{a.name}</span>
          <span className="text-xs text-muted-foreground">{a.paused ? "Paused" : providers[a.provider]}</span>
          {index >= 0 && <Tag color="blue">{index + 1}</Tag>}
        </label>;
      })}
    </fieldset>
    <p className="text-xs leading-relaxed text-muted-foreground">
      Each reply uses a run. Members can share workspace details with every selected provider.
    </p>
    <DialogFooter>
      <Button disabled={busy || members.length < 2 || !name.trim()}>Create group</Button>
    </DialogFooter>
  </form>;
}

const Answer = memo(function Answer({ text }: { text: string }) {
  return <div className="prose-chat min-w-0 overflow-x-auto text-sm leading-relaxed wrap-anywhere">
    <ReactMarkdown remarkPlugins={[remarkGfm]} components={{
      img: ({ alt }) => <span>{alt}</span>,
      a: ({ href, children }) => href && /^https?:\/\//i.test(href)
        ? <a href={href} className="text-primary underline" rel="noreferrer" target="_blank">{children}</a>
        : <span>{children}</span>,
    }}>{text}</ReactMarkdown>
  </div>;
});

function TestResult({ result, draftFix }: { result: NonNullable<Turn["verification"]>; draftFix?: () => void }) {
  return <div className="space-y-2 rounded-lg border bg-muted/20 px-3 py-2 text-xs">
    <div className="flex flex-wrap items-center gap-2">
      <FlaskConical className="size-3.5 shrink-0 text-muted-foreground" />
      <span role="status" className="min-w-0 flex-1 wrap-anywhere">{result.summary}</span>
      {draftFix && result.status !== "passed" &&
        <Button variant="outline" size="xs" onClick={draftFix}><Wrench />{result.status === "blocked" ? "Draft diagnosis" : "Draft fix"}</Button>}
    </div>
    {result.output && <details>
      <summary className="w-fit cursor-pointer text-muted-foreground hover:text-foreground">Test output</summary>
      <pre tabIndex={0} className="mt-2 max-h-[36dvh] overflow-auto rounded-md bg-zinc-950 p-3 font-mono text-xs leading-5 whitespace-pre-wrap text-zinc-100 wrap-anywhere">{result.output}</pre>
    </details>}
  </div>;
}

// Keep the original reply available for copying, review and Activity. Older
// messages may have been written before the worker finished verification.
function ForgeReply({ turn, children }: { turn: Turn; children: ReactNode }) {
  const [expanded, setExpanded] = useState(false);
  const text = turn.verification && !turn.answer.includes("```")
    ? turn.answer.replace(/^(?:[-*] )?Automatic Docker verification is pending\.?[ \t]*$/gim, "").trim()
    : turn.answer;
  const long = text.length > 420 || text.split("\n").length > 7;
  const intro = text.split(/\n\s*\n/, 1)[0];
  const preview = intro.length <= 320 && !intro.includes("```") ? intro : null;
  const visible = long && !expanded ? preview : text;
  return <>
    {visible === null
      ? <p className="line-clamp-3 text-sm whitespace-pre-wrap wrap-anywhere">{text.slice(0, 320)}…</p>
      : visible && <Answer text={visible} />}
    <details className="group space-y-2 text-xs text-muted-foreground"
      onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary className="w-fit cursor-pointer py-1 hover:text-foreground">
        <span className="group-open:hidden">{long ? "Show full reply" : "Details"}</span>
        <span className="hidden group-open:inline">Hide details</span>
      </summary>
      {children}
    </details>
  </>;
}

function ResponseRow({ draftFix, planned, terminal, inspect, turn, agent, helper, retry, save, busy, onMission, activity, reviewCommand }: {
  draftFix?: () => void; terminal: boolean; inspect: () => void; reviewCommand?: () => void;
  planned: boolean; helper: boolean; retry: (turn: Turn) => void; turn: Turn; agent: Resident; save: Save; busy: boolean; activity: boolean;
  onMission: Props["onMission"];
}) {
  const open = pending(turn);
  const running = turn.status === "running";
  const waiting = holdReason(agent) || "Queued";
  const check = turn.verification;
  const compact = !activity && !terminal && !turn.local && /^forge$/i.test(agent.name) && turn.thread === agent.id;
  const actions = turn.answer && (
    <div className="flex flex-wrap items-center gap-1 text-muted-foreground">
      <Button variant="ghost" size="xs" onClick={async () => {
        try { await navigator.clipboard.writeText(turn.answer); toast.success("Reply copied"); }
        catch { toast.error("Clipboard unavailable. Select the reply to copy it."); }
      }}><Copy />Copy</Button>
      {!turn.local && turn.status === "completed" && <>
        {turn.thread === agent.id && <Remember turn={turn} save={save} busy={busy} />}
        {onMission && <Button size="xs" variant="ghost" onClick={() => onMission(turn.answer, agent.folder)}>
          <MissionIcon />Draft mission
        </Button>}
        <RateReply turn={turn} busy={busy} save={save} />
      </>}
    </div>
  );
  const badge = reviewCommand ? "Needs approval" : turn.status === "queued" ? waiting :
    running ? "Running" : check?.status === "blocked" ? "Tests blocked" : check?.status === "failed" ? "Tests failed" :
    turn.status === "completed" ? (turn.prUpdate?.issue ? "Review PR" : check?.status === "passed" ? "Tests passed" : compact ? "Replied" : "Done") :
    turn.status === "failed" ? "Failed" : "Stopped";
  const color = running ? "blue" : check?.status === "blocked" ? "orange" :
    turn.status === "failed" || check?.status === "failed" ? "red" : turn.status === "completed" ? "green" : "gray";
  return <div id={"turn-" + turn.id} tabIndex={-1}
    className="flex scroll-mt-4 gap-2.5 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring">
    <div className="shrink-0 [&_.buddy]:size-9">{turn.local
      ? <ListChecks className="m-2 size-5 text-muted-foreground" /> : <Companion id={agent.id} active={running} />}</div>
    <div className="min-w-0 flex-1 space-y-2">
      <div className="flex min-h-7 flex-wrap items-center gap-2">
        <span className="max-w-full truncate font-medium">{turn.local ? (turn.reason.startsWith("Local memory") ? "Memory and tasks" : "Task status") : agent.name}</span>
        {(terminal || activity || !turn.local) &&
          <Tag className="h-auto min-h-5 whitespace-normal" color={color}>{badge}</Tag>}
        <time className="font-mono text-[11px] text-muted-foreground">{time(turn.createdAt)}</time>
        {turn.status !== "completed" && (!compact || !check || open) && ((!planned && !turn.handoff) || open) && <Button size="xs" variant="outline" disabled={busy} title={!open && check ? "Repeat the entire run with a new Codex turn" : undefined}
          onClick={() => open ? save({ action: "stop", id: turn.id }) : retry(turn)}>
          {open ? <><Square />Stop</> : <><RotateCcw />{check ? "Retry run" : "Retry"}</>}
        </Button>}
      </div>
      {turn.handoff && !open && turn.status !== "completed" && <p className="text-sm text-muted-foreground">
        Send a new message to Commando to try again.
      </p>}
      <PRResult turn={turn} />
      {!compact && <RunDetails turn={turn} activity={activity} helper={helper} />}
      {activity && <p className="line-clamp-3 wrap-anywhere">{turn.prompt}</p>}
      {terminal ? <ConsoleLog turn={turn} live={running} /> : running ? <LiveStep turn={turn} open={inspect} /> :
        activity && (turn.trace || turn.activity) ? <details>
          <summary className="cursor-pointer text-xs text-muted-foreground">View log</summary>
          <ConsoleLog turn={turn} live={false} />
        </details> : null}
      {activity && turn.answer && <details>
        <summary className="cursor-pointer text-sm font-medium">Full reply</summary>
        <Answer text={turn.answer} />
      </details>}
      {reviewCommand && <Button size="sm" disabled={busy} onClick={reviewCommand}>Review command</Button>}
      {check && (!compact || check.status !== "passed") && <TestResult result={check} draftFix={draftFix} />}
      {turn.error && turn.error !== check?.summary && <p className="text-sm whitespace-pre-wrap text-destructive wrap-anywhere">{turn.error}</p>}
      {compact && !open && <ForgeReply turn={turn}>
        {check?.status === "passed" && check.output && <TestResult result={check} />}
        <RunDetails turn={turn} activity={false} helper={helper} />
        {actions}
        {check && turn.status !== "completed" && !planned &&
          <Button size="xs" variant="outline" disabled={busy} onClick={() => retry(turn)}>
            <RotateCcw />Retry entire run
          </Button>}
      </ForgeReply>}
      {!compact && !activity && turn.answer && <>
        {turn.local ? <p className="whitespace-pre-wrap wrap-anywhere">{turn.answer}</p> : /^```lead-plan\b/m.test(turn.answer) ?
          <details><summary className="cursor-pointer">Team proposal · show original reply</summary><Answer text={turn.answer} /></details>
          : <Answer text={turn.answer} />}
        {actions}
      </>}
    </div>
  </div>;
}

type ConversationProps = {
  card?: ClientSession; updated?: number; refreshCard?: () => void;
  data: Snapshot; current: Resident | Room; edit: (tab: Panel, jump: Jump) => void;
  task: Task; choose: (id: string) => void; chooseProject: (folder: string) => void;
  save: Save; busy: boolean; onMission: Props["onMission"]; embedded?: boolean; back: () => void;
  visit: (thread: string, id: string, project?: string, turnId?: string) => void;
  history?: () => void; linkedTurn?: string; terminal: boolean; setTerminal: (value: boolean) => void;
  draft: string; changeDraft: (value: string, destination?: string) => void;
};

function Conversation({ card, updated, refreshCard, embedded, history, terminal, setTerminal, data, current, task, choose, chooseProject, edit, save, busy, onMission, back, visit, linkedTurn, draft, changeDraft }: ConversationProps) {
  const [tools, setTools] = useState(false);
  const [review, setReview] = useState<Review>();
  const [pr, reviewPR] = useState<PRRequest>();
  const [commandId, selectCommand] = useState<string>();
  const [activity, setActivity] = useState(false);

  const [source, setSource] = useState<{ id: string } | undefined>(linkedTurn ? { id: linkedTurn } : undefined);
  const message = useRef<HTMLTextAreaElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const follow = useRef(!linkedTurn);
  const sentImages = useRef<(() => void) | undefined>(undefined);
  const attempt = useRef<{ taskId: string; prompt: string; requestId: string; alongside?: boolean; independent?: boolean; images?: string[] } | null>(null);
  const byId = new Map(data.agents.map(a => [a.id, a]));
  const room = "members" in current ? current : undefined;
  const agent = "provider" in current ? current : undefined;
  const secondary = !!data.project && data.project !== agent?.folder;
  const members = room?.members.map(id => byId.get(id)!) ?? [agent!];
  const helpers = new Set(data.delegations.filter(d => !d.sourceTurnId).map(d => d.childTaskId));
  const planChild = data.delegations.some(d => d.childTaskId === task.id && d.planSource);
  const canPlan = !!(agent && data.personal && data.project && !task.plan &&
    !data.delegations.some(d => d.childTaskId === task.id));
  const draftPlan = canPlan && agent && data.project ? () => {
      const candidates = data.agents.filter(a => a.id !== agent.id && a.projects.includes(data.project!) &&
        !(data.settings.cliOnly && a.provider === "compatible")).map(a => a.name);
      if (!candidates.length) return toast.error("Add another agent with access to this project first.");
      const prefix = teamRequest + " Available specialists " + JSON.stringify(candidates);
      const next = draft.startsWith(prefix) ? draft : prefix + "\n\nGoal · " + draft;
      if (next.length > 16000) return toast.error("Shorten the draft before adding a request.");
      changeDraft(next);
      requestAnimationFrame(() => message.current?.focus());
    } : undefined;
  const directCodex = agent?.provider === "codex" && data.personal && !helpers.has(task.id) ? agent : undefined;
  const runner = directCodex?.runner ?? "exec";
  const access = directCodex?.access?.find(a => a.folder === data.project);
  const [editTask, allowEdit] = useState("");
  const projectInfo=data.projects?.find(p=>p.folder===data.project);
  const sharedName=projectInfo?.name;
  const repository=projectInfo?.repository;
  const active = data.turns.filter(pending);
  const macReadOnly=task.execution==="local" && data.mac?.online &&
    !data.mac.capabilities.some(c=>c.projectId===task.projectId && c.provider==="codex" && c.files==="write");
  const canEdit = sharedName && agent?.provider === "codex" && !helpers.has(task.id) && !macReadOnly;
  const localHost=task.execution==="local";
  const defaultEdits=!localHost && data.defaultEdits;
  const waiting=hostStatus(data,task,agent?.provider) || (macReadOnly &&
    active.some(t=>t.taskId===task.id && t.permissions?.files==="write") ? "Waiting for Mac edit access" : undefined);
  const gitCommand=repository && task.execution==="cloud" && /^\/git (merge|pr)$/.test(draft.trim());
  const unavailable=!!data.projects && !!agent && (!projectInfo || repository?.revoked || (localHost &&
    (task.device!==data.mac?.device || !data.mac?.grants.includes(task.projectId ?? ""))));
  const empty=!data.turns.some(t=>t.taskId===task.id);
  const checkoutStatus=data.projects && agent && <>
    <CheckoutStatus task={task} project={projectInfo} online={data.online} mac={data.mac} empty={empty}/>
    {task.recovery && data.project && <InterruptedWrite task={task} project={data.project}
      key={task.recovery.other ? task.id : [task.recovery.turnId,task.recovery.attempt,task.recovery.queued,task.control?.revision].join("/")}
      turns={data.turns} busy={busy || unavailable} save={save} />}
  </>;
  const hold=unavailable ? "Disconnected. Check project and host access to continue here." : task.reconcile ? "Resolve the interrupted edit before sending." :
    task.transfer && task.transfer.stage!=="done" && !(gitCommand && task.transfer.delivery) ? "Project paused for review." : undefined;
  const hostChoice=data.routing && agent && data.project && task.routeRevision ?
    <TaskHost key={task.id} task={task} projectName={sharedName} linked={!!repository} repositories={data.repositories} project={data.project} save={save} busy={busy}
      empty={empty} available={!!task.projectId && !!data.mac?.grants.includes(task.projectId)}/> : undefined;
  const delivery=repository && data.routing && data.project && agent ?
    <SharedDelivery key={task.id} task={task} project={data.project} repository={repository} save={save} busy={busy}/> : undefined;
  const editsEnabled = !!canEdit && (defaultEdits ? editTask !== task.id : editTask === task.id);
  const toggleEdits = (value: boolean) => allowEdit(value === !!defaultEdits ? "" : task.id);
  const permissions = editsEnabled ? { ...restricted, files: "write" as const }
    : directCodex && access?.files === "read"
    ? { ...directCodex.permissions, files: "read" as const }
    : directCodex?.permissions ?? restricted;
  const [accessChoice, setAccessChoice] = useState<{ task: string; mac: boolean }>();
  const canUseMac = runner === "native" && permissions.files === "write" && permissions.config === "personal" &&
    permissions.mcp === "restricted" && data.personal?.mac && !data.delegations.some(d => d.childTaskId === task.id);
  const useMac = canUseMac && (task.native ? task.native.mac :
    accessChoice?.task === task.id ? accessChoice.mac : !data.writeGrant);
  const mac = useMac ? data.personal?.mac : undefined;
  const writeGrant = !mac && runner === "native" && permissions.files === "write" ? data.writeGrant : null;
  const blocked = runner === "native" && task.native?.state === "blocked";
  const personal = permissions.config === "personal" ? data.personal : null;
  const context = agent && isContinuation(draft)
    ? routingContext(task, data.turns.find(turn => turn.id === task.latestTurnId)) : undefined;
  const preview = previewRoutes(members, draft, task.reasoning, data.settings.cliOnly, permissions,
    personal ?? undefined, runner, context, task.native?.model);
  if (canEdit && preview.warning?.startsWith("Read-only agent.")) {
    preview.warning = "Select Allow edits to review a change to this project.";
  }
  if (task.reconcile) preview.warning = "Resolve the interrupted edit before sending.";
  const held = new Map<string, string[]>();
  for (const member of members) {
    const reason = holdReason(member);
    if (reason) held.set(reason, [...(held.get(reason) ?? []), member.name]);
  }
  // Activity keeps submission order. In chat, a held prompt can run after
  // the intervention even though it was submitted first.
  const turns = activity ? data.turns : data.turns.filter(t => t.taskId === task.id)
    .sort((a, b) => Number(a.status === "queued") - Number(b.status === "queued") || a.sequence - b.sequence);
  const latestPlanRequest = canPlan && turns.find(t => t.id === task.latestTurnId)?.prompt.startsWith(teamRequest);
  const last = turns.findLast(t => t.status === "running") ?? turns.at(-1);
  const jump = (turn: Turn) => {
    follow.current = false;
    choose(turn.taskId);
    setActivity(false);
    setTerminal(false);
    setSource({ id: turn.id });
  };
  useLayoutEffect(() => {
    if (source) {
      const el = document.getElementById("turn-" + source.id);
      el?.focus({ preventScroll: true });
      el?.scrollIntoView({ block: "start" });
    }
  }, [source]);
  useLayoutEffect(() => {
    const el = body.current;
    if (el && follow.current && !activity) el.scrollTop = el.scrollHeight;
  }, [activity, terminal, task.id, last?.id, last?.status, last?.answer, last?.activity, last?.trace, last?.verification?.status, active.length, data.approvals?.length]);
  useLayoutEffect(() => {
    const el = body.current;
    if (!el || activity) return;
    // A longer route explanation can shrink the transcript while composing.
    const observer = new ResizeObserver(() => {
      if (follow.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [activity, task.id]);

  function retry(turn: Turn) {
    const target = data.tasks.find(t => t.id === turn.taskId);
    if (!canSend(target)) return toast.error("Take control of this task before retrying.");
    if (turn.runner === "native" && target?.native?.state === "blocked") {
      jump(turn);
      toast.error("Review the task checkpoint and choose Fresh thread before retrying.");
      return;
    }
    const retryAccess = agent?.access?.find(a => a.folder === data.project);
    if (turn.permissions.files === "write" && retryAccess?.files === "read") {
      return toast.error("This project is now read only. Review Approved folders before retrying a write.");
    }
    const operation = { action: "retry" as const, accessRevision: helpers.has(turn.taskId) ? undefined : retryAccess?.revision, controlRevision: target?.control?.revision, id: turn.id, runner: turn.runner, permissions: turn.permissions };
    if (turn.permissions.files !== "write") return void save(operation);
    if (!target || !agent) return;
    if (!turn.permissions.mac && data.writeGrant && turn.runner === "native" && !helpers.has(target.id)) {
      return void save({ ...operation, writeGrant: data.writeGrant });
    }
    const writeApproval = { mac: turn.permissions.mac, taskId: target.id, cwd: data.project ?? agent.folder, prompt: turn.prompt };
    setReview({ desktopId: turn.permissions.desktop, operation: { ...operation, writeApproval }, task: target, route: describeRoute(turn, turn.effort, turn.reason) });
  }

  async function submit(operation: Extract<Action, { action: "retry" | "send" }>, lookup = false) {
    setReview(undefined);
    follow.current = true;
    if (await save(operation) && operation.action === "send" && !lookup) {
      allowEdit("");
      if (operation.images) sentImages.current?.();
      sentImages.current = undefined;
      attempt.current = null;
      changeDraft("");
    }
  }

  const pendingHere = active.filter(t => t.taskId === task.id);
  const here = pendingHere.length > 0;
  const runningHere = pendingHere.filter(t => t.status === "running");
  const stopTarget = runningHere.length === 1 ? runningHere[0] : pendingHere.length === 1 ? pendingHere[0] : undefined;
  const intent = here && agent && !activity && !preview.local && !context &&
    !data.delegations.some(d => d.childTaskId === task.id) && suggestPR(draft) === null
    ? conversationIntent(draft) : "follow";

  function askAlongside() {
    if (!agent || busy || unavailable || !canSend(task)) return;
    const prompt = draft.trim();
    const requestId = attempt.current?.taskId === task.id && attempt.current.prompt === prompt &&
      attempt.current.alongside ? attempt.current.requestId : crypto.randomUUID();
    attempt.current = { taskId: task.id, prompt, requestId, alongside: true };
    return submit({ action: "send", alongside: true, thread: agent.id, taskId: task.id,
      prompt, requestId, runner: "exec", permissions: restricted, reasoning: "auto",
      execution: task.execution, routeRevision: task.routeRevision, accessRevision: access?.revision,
      controlRevision: task.control?.revision,
      expectedRoutes: [{ id: agent.id, provider: agent.provider, model: agent.model }] });
  }

  async function send(lookup = false, images?: string[], onSent?: () => void, keepHere = false) {
    const prompt = lookup ? "/status" : draft.trim() || (images?.length ? "Describe the attached image(s)." : "");
    if (busy || unavailable || !canSend(task) || !prompt || (!lookup && (preview.warning || (blocked && !preview.local)))) return;
    const route = lookup || images?.length || keepHere ? "follow" : intent;
    if (route === "question") return askAlongside();
    if (route === "stop") {
      if (!stopTarget) return toast.info("Choose the run to stop below.");
      if (await save({ action: "stop", id: stopTarget.id })) changeDraft("");
      return;
    }
    if (route === "ask") return toast.info("Choose this task, a read-only question or a new task.");
    const independent = route === "job";
    const taskId = task.id;
    const requestId = !lookup && attempt.current?.independent === independent && !attempt.current?.alongside && attempt.current?.prompt === prompt && attempt.current.taskId === taskId &&
      attempt.current.images?.length === images?.length && !images?.some((url,i)=>attempt.current?.images?.[i] !== url)
      ? attempt.current.requestId : crypto.randomUUID();
    if (!lookup) {
      attempt.current = { taskId, prompt, requestId, images, independent };
      sentImages.current = onSent;
    }
    const expectedRoutes = members.map(({ id, provider, model }) => ({ id, provider, model }));
    const local = lookup || preview.local;
    const operation = { action: "send" as const, independent: independent || undefined, execution:task.execution, routeRevision:task.routeRevision, images, accessRevision: local ? undefined : access?.revision, controlRevision: task.control?.revision, thread: current.id, taskId, prompt, requestId, expectedRoutes,
      runner, reasoning: task.reasoning, permissions: local ? restricted : { ...permissions, mac },
      expectedContext: local ? undefined : context?.version,
      expectedPersonal: !local && personal ? { model: personal.model, effort: personal.effort } : undefined };
    if (!local && agent && permissions.files === "write") {
      if (editsEnabled && defaultEdits) return submit({...operation,useDefaultEdits:true});
      const destination = independent ? { ...task, id: requestId, title: "Task · " + requestId.slice(0, 8),
        native: null, worktree: null } : task;
      const writeApproval = { mac, taskId: destination.id, cwd: data.project ?? agent.folder, prompt };
      const number = suggestPR(prompt);
      if (!mac && number !== null && data.project && runner === "native" && !data.delegations.some(d => d.childTaskId === taskId)) {
        reviewPR({ project: data.project, number, operation: { ...operation, ...(writeGrant ? { writeGrant } : { writeApproval }) } });
        return;
      }
      if (writeGrant) return submit({ ...operation, writeGrant });
      return setReview({ desktopId: data.personal?.desktop, operation: { ...operation, writeApproval }, task: destination,
        route: independent ? previewRoutes(members, prompt, "auto", data.settings.cliOnly, permissions,
          personal ?? undefined, runner).labels[0] : preview.labels[0] });
    }
    await submit(operation, lookup);
  }
  const parent = data.turns.find(t => t.taskId === task.id)?.parentTask;
  const others = active.filter(t => t.status === "running" && t.taskId !== task.id && data.tasks.some(k => k.id === t.taskId));
  const parallel = agent && !helpers.has(task.id) && !activity && (here || parent || others.length > 0) &&
    <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
      {parent && !others.some(t => t.taskId === parent) && data.tasks.some(k => k.id === parent && !k.archived) &&
        <Button type="button" variant="link" size="xs" onClick={() => choose(parent)}>Return to original task</Button>}
      {others.map(t => <button key={t.id} type="button" disabled={busy} onClick={() => choose(t.taskId)}
        className="block w-full truncate py-1 text-left hover:underline">
        Running · {data.tasks.find(k => k.id === t.taskId)?.title} · {t.activity.trim().split("\n").at(-1)?.replace(/^\d\d:\d\d:\d\d UTC\s+/, "") || "Starting…"}
      </button>)}
      {here && <>
        {draft.trim() && !preview.local && !context && !data.delegations.some(d => d.childTaskId === task.id) &&
          <Button type="button" size="sm" variant="outline" disabled={busy || unavailable || !canSend(task)}
            title="Send text only in a separate read-only task with a snapshot of this checkpoint. Uses the profile model and isolated settings."
            onClick={() => void askAlongside()}>Ask alongside · read only</Button>}
        {intent === "stop" && !stopTarget && pendingHere.map(turn =>
          <Button key={turn.id} type="button" variant="outline" size="sm" disabled={busy || !canSend(task)}
            onClick={async () => {
              if (await save({ action: "stop", id: turn.id })) changeDraft("");
            }}>Stop {turn.status === "running" ? "active" : "queued"} run · {turn.prompt.slice(0, 28)}</Button>)}
        {["ask", "job", "question"].includes(intent) &&
          <Button type="button" variant="outline" size="sm" disabled={busy || unavailable || !canSend(task)}
            onClick={() => void send(false, undefined, undefined, true)}>Queue here</Button>}
        <span>{({
          question: "Send asks separately with read-only access.",
          job: "Send starts a separate task when capacity and access allow.",
          correction: "This correction will queue here. The current run will continue unchanged.",
          ask: "Which task should handle this? Choose an option.",
          stop: stopTarget ? "Send stops the " + (stopTarget.status === "running" ? "active" : "queued") + " run here." : "Select a run to stop. Other runs will continue.",
          follow: "Follow-ups wait here. Separate tasks can run together when capacity and access allow.",
        })[intent]}</span>
        <Button type="button" size="sm" variant="ghost" disabled={busy || unavailable || !canSend(task)}
          onClick={() => {
            const title = "Task " + (data.tasks.length + 1) + " · " + new Date().toLocaleTimeString();
            void save({ action: "newTask", thread: current.id, generalId: data.tasks[0].id, title, objective: "" },
              id => changeDraft(draft, id));
          }}><Plus />{draft.trim() ? "Move draft to new task" : "New parallel task"}</Button>
      </>}
    </div>;
  const writeReview = review && <WriteReview localHost={localHost} sharedName={sharedName} review={review} busy={busy} cancel={() => setReview(undefined)}
      trustAgent={!review.operation.permissions.mac && agent?.runner === "native" && permissions.files === "write" && data.personal &&
        !helpers.has(review.task.id) && review.operation.runner === "native" ? agent.name : undefined}
      approve={(remember, extras) => void submit(extras
        ? { ...review.operation, permissions: { ...review.operation.permissions, ...extras },
          writeApproval: { ...review.operation.writeApproval, ...extras } }
        : remember
        ? { ...review.operation, writeApproval: { ...review.operation.writeApproval, remember } }
        : review.operation)} />;
  if (agent?.chat && data.projects && agent.provider !== "compatible" && !tools && !activity && !terminal) {
    const own = turns.filter(t => t.taskId === task.id);
    const running = own.find(t => t.status === "running") ?? own.find(pending);
    const messages: ChatItem[] = [];
    for (const turn of own) {
      messages.push({kind:"user", text:"[image]\n".repeat(turn.imageCount ?? 0)+turn.prompt, ts:turn.createdAt});
      if (turn.answer) messages.push({kind:"assistant", text:turn.answer});
      if (turn.status !== "completed") messages.push({kind:"assistant", text:turn.error ||
        ({ running:turn.activity.trim().split("\n").at(-1)?.replace(/^\d\d:\d\d:\d\d UTC\s+/, "") || "Working…", queued:waiting || "Queued…", failed:"Run failed.", stopped:"Stopped." })[turn.status]});
    }
    const session: ClientSession = {
      key: task.id, title: card?.key === task.id ? card.title : data.tasks[0]?.id === task.id ? agent.name : task.title,
      agent:agent.provider, cwd:sharedName, model:agent.model || own.at(-1)?.model, live:card?.live ?? true, hasTranscript:true,
      context:card?.context, sessionId:task.id,
      startedAt:own[0]?.createdAt ?? 0, updatedAt:own.at(-1)?.createdAt ?? 0,
      status:running ? "running" : "waiting", attention:own.at(-1)?.status === "failed" ? "error" : undefined,
    };
    return <>
      <SessionDetail key={task.id} session={session} home="" now={updated ?? session.updatedAt}
        onClose={back} onRead={() => {}} onChanged={() => refreshCard?.()}
        shared={{
          parallel, checkoutStatus, delivery, hostChoice, localHost, messages, draft, changeDraft, send: (images,onSent) => void send(false,images,onSent),
          closeSession: async () => { await changeCard(task.id,"close"); refreshCard?.(); back(); },
          resume: async () => { await changeCard(task.id,"restore"); refreshCard?.(); }, busy: busy || unavailable || !canSend(task) || !!planChild,
          warning: hold || preview.warning || (!canSend(task) ? "Open the run log to manage control of this chat." : undefined),
          interrupt: running ? () => void save({action:"stop",id:running.id}) : undefined,
          openTools: () => { setTools(true); setTerminal(true); },
          rename: async name => { await changeCard(task.id,"rename",name); refreshCard?.(); },
          edits: canEdit ? {enabled:editsEnabled, toggle:toggleEdits} : undefined,
        }} />
      {writeReview}
    </>;
  }
  return <section className="@container/chat flex min-h-0 min-w-0 flex-1 flex-col">
    <header className="app-drag flex min-w-0 shrink-0 items-center gap-1 border-b px-2 py-2 @md/chat:gap-2 @md/chat:px-4">
      <Button className={embedded || tools ? undefined : "md:hidden"} size="icon" aria-label={tools ? "Back to chat" : embedded ? "Back to sessions" : "All agents"} variant="ghost"
        onClick={tools ? () => { setTools(false); setActivity(false); setTerminal(false); } : back}><ChevronLeft /></Button>
      <div className="hidden @md/chat:block [&_.buddy]:size-9">
        {agent ? <Companion id={agent.id} active={active.some(t => t.status === "running")} /> : <Users className="size-5" />}
      </div>
      <div className="min-w-0 flex-1">
        <h1 className="truncate text-base font-medium tracking-tight">{current.name}</h1>
        <p className="truncate text-xs text-muted-foreground">{agent
          ? [providers[agent.provider], agent.model || personal?.model || "CLI default", agent.paused && "Paused"].filter(Boolean).join(" · ")
          : members.map(a => a.name).join(" · ")}</p>
      </div>
      {hostChoice}{delivery}
      {agent && data.projects && <GhosttyButton key={task.id} taskId={task.id} compact/>}
      <nav aria-label="Conversation views" className="flex items-center gap-0.5 rounded-lg bg-muted/50 p-0.5 text-muted-foreground">
        {([
          { label: "Chat", Icon: MessageSquare, selected: !activity && !terminal },
          { label: "Terminal", Icon: Terminal, selected: terminal },
          { label: "Activity", Icon: Activity, selected: activity },
        ] as const).map(({ label, Icon, selected }) => (agent || label !== "Terminal") && <Button key={label}
          size="sm" variant="ghost" aria-label={label} aria-pressed={selected}
          title={label === "Terminal" ? "Read this task’s command log and replies" : label}
          className={cn("px-2", selected && "bg-background text-foreground shadow-sm")}
          onClick={() => {
            follow.current = label !== "Activity";
            setActivity(label === "Activity");
            setTerminal(label === "Terminal");
          }}>
          <Icon /><span className={selected ? "hidden @sm/chat:inline" : "hidden @xl/chat:inline"}>{label}</span>
          {label === "Activity" && active.length > 0 && <span className="font-mono text-xs">{active.length}</span>}
        </Button>)}
      </nav>
      {agent && <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" aria-label="Agent settings" title="Agent settings"><Settings2 /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          {repository && data.project && <DropdownMenuItem disabled={busy || repository.revoked} onSelect={()=>{
            if (confirm("Disconnect "+repository.name+"? This stops its queued and running work. Retain all task branches and workspaces, including possible unsaved changes."))
              void save({action:"disconnectRepository",project:data.project!,repositoryId:repository.id});
          }}>{repository.revoked ? "Disconnected" : "Disconnect"} {repository.name}</DropdownMenuItem>}
          <DropdownMenuItem onSelect={() => edit("profile", jump)}><Settings2 />Profile</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => edit("memory", jump)}><BookOpen />Memory{data.suggestions?.length ? " · " + data.suggestions.length + " to review" : ""}</DropdownMenuItem>
          {!secondary && <DropdownMenuItem onSelect={() => edit("routine", jump)}>
            <CalendarClock />Routine{agent.nextRun && <span className="size-1.5 rounded-full bg-chart-2" />}
          </DropdownMenuItem>}
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={busy} onSelect={() => void save({ action: agent.paused ? "resume" : "pause", id: agent.id })}
            title={agent.paused ? "Resume queued work" : "Pause new runs. Active runs continue."}>
            {agent.paused ? <><Play />Resume agent</> : <><Pause />Pause agent</>}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>}
    </header>
    {checkoutStatus}
    {(!activity || (agent?.provider === "codex" && data.personal && data.project)) &&
      <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-1 border-b px-2 py-1.5 @md/chat:px-4">
        {data.projects && agent && !agent.chat && data.project &&
          <ProjectSelect projects={data.projects} value={data.project} busy={busy} choose={async folder => {
            if (await openProject(agent, folder, save)) chooseProject(folder);
          }} />}
        {agent?.provider === "codex" && data.personal && data.project &&
          <div className="min-w-0 flex-[1_1_10rem] @2xl/chat:max-w-64">
            <ProjectBar key={JSON.stringify([agent.folder, agent.model, agent.permissions, agent.runner])}
              agent={agent} project={data.project} choose={chooseProject} save={save} busy={busy} />
          </div>}
        {!activity && <TaskBar visit={visit} draftPlan={draftPlan} history={history} key={"tasks-" + task.id} data={data} task={task} busy={busy} save={save} jump={jump}
          choose={id => { follow.current = true; setSource(undefined); choose(id); }} />}
      </div>}
    {agent && data.project && !!data.approvals?.length &&
      <CommandInbox key={data.project} agent={agent} project={data.project} tasks={data.tasks} requests={data.approvals} selected={commandId} select={selectCommand}
        busy={busy} save={save} />}
    {!activity && agent && data.project && <SessionBar task={task} project={data.project}
      active={active.filter(t => t.taskId === task.id)} busy={busy} save={save}
      awaitingApproval={data.approvals?.some(r => r.taskId === task.id)} />}
    {!activity && !task.plan && !task.proposal && latestPlanRequest && <p role="status" className="px-4 py-1 text-xs text-muted-foreground">
      No valid team plan in the latest reply. Ask for a revised proposal using Task tools.
    </p>}
    {!activity && agent && <DelegationBar key={"delegate-" + task.id} data={data} task={task} agent={agent}
      busy={busy || unavailable || !canSend(task)} save={save} visit={visit} propose={() => {
        const prefix = "Propose one scoped assignment to Forge for this task in a fenced forge-brief block. Include limits and expected evidence. Omit private details.";
        const next = draft.startsWith(prefix) ? draft : prefix + "\n\n" + draft;
        if (next.length > 16000) return toast.error("Shorten the draft before adding a request.");
        changeDraft(next);
        message.current?.focus();
      }} />}
    {hold && !task.recovery && <p role="status" className="px-4 pt-2 text-center text-xs text-muted-foreground">{hold}</p>}
    {waiting && active.some(t=>t.taskId===task.id) && <p role="status" className="px-4 pt-2 text-center text-xs text-muted-foreground">{waiting}</p>}
    {!localHost && !data.online && data.expected && active.length > 0 && <p role="status" className="px-4 pt-3 text-center text-xs text-muted-foreground">
      Waiting for the worker. If this continues, check the worker on your host.
    </p>}
    {!localHost && data.online && active.length > 0 && (data.capacity.pressure || (data.capacity.memoryLimited && active.some(t => t.status === "queued"))) &&
      <p role="status" className="px-4 pt-3 text-center text-xs text-muted-foreground">
        {data.capacity.pressure === "elevated" ? "Elevated memory pressure. New runs start one per second."
          : data.capacity.pressure === "critical" ? "Critical memory pressure. New runs will resume automatically when pressure drops."
          : "Low host memory. The worker will check again automatically."}
      </p>}
    <div key={activity ? "activity" : task.id} ref={body} className="min-h-0 flex-1 overflow-y-auto"
      onScroll={e => { const el = e.currentTarget; follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
      <div className="mx-auto flex min-h-full max-w-3xl flex-col gap-6 px-4 py-6 md:px-7">
        {!turns.length && <div className="my-auto flex flex-col items-center gap-3 py-6 text-center">
          {activity ? <Activity className="size-7 text-muted-foreground" /> : agent
            ? <Companion id={agent.id} /> : <Users className="size-8 text-muted-foreground" />}
          <p className="max-w-full text-xl font-medium tracking-tight wrap-anywhere">{activity ? "No runs yet" :
            task.id === data.tasks[0].id ? current.name : task.title}</p>
          <p className="max-w-md text-sm leading-relaxed text-muted-foreground wrap-anywhere">
            {activity ? "Run details will appear here after the first message." : task.objective ? task.objective.slice(0, 240) : agent
              ? /^forge$/i.test(agent.name) ? "Describe what you want to build or fix."
              : task.id === data.tasks[0].id ? "Ask project questions here. Use New task for work you want to track separately."
                : agent.instructions.slice(0, 200) || "Send a task below. You can come back to this chat at any time."
              : "Every agent responds once in order. Replies are shared with the other members."}
          </p>
        </div>}
        {(activity ? [...turns].reverse() : turns).map((turn, index) => {
          const prev = turns[index - 1];
          const approval = turn.status === "running" && data.approvals?.find(r => r.taskId === turn.taskId);
          const duplicate = turn.source === "group" && prev?.createdAt === turn.createdAt && prev.prompt === turn.prompt;
          return <article key={turn.id} className="min-w-0 space-y-4">
            {activity && <Button size="xs" variant="link" className="max-w-full px-0" onClick={() => jump(turn)}>
              <span className="truncate">{data.tasks.find(t => t.id === turn.taskId)?.title}</span>
            </Button>}
            {!activity && turn.repair && <details className="rounded-lg bg-muted/40 px-3 py-2 text-xs text-muted-foreground wrap-anywhere">
              <summary className="cursor-pointer font-medium text-foreground">Automatic fix · one extra Codex turn</summary>
              <p className="mt-1">{turn.prompt}</p>
            </details>}
            {!activity && turn.handoff === "implementation" && <p className="text-xs text-muted-foreground">
              Commando assigned this request to Forge · Same Cloud workspace
            </p>}
            {!activity && turn.handoff !== "implementation" && !turn.repair && !duplicate && <div className="ml-auto w-fit max-w-[92%] rounded-lg bg-muted px-3.5 py-2.5 leading-relaxed whitespace-pre-wrap wrap-anywhere">
              {turn.controllerRevision != null && <div className="mb-1 text-xs text-muted-foreground">Intervention</div>}
              {turn.source === "routine" && <div className="mb-1 flex items-center gap-1 text-xs text-muted-foreground"><CalendarClock className="size-3.5" />Routine</div>}
              {turn.prompt.startsWith(teamRequest) ? <details>
                <summary className="cursor-pointer">Plan · {turn.prompt.split("\n\nGoal · ").at(-1)?.slice(0, 120)}</summary>
                {turn.prompt}
              </details> : turn.prompt}
            </div>}
            <ResponseRow draftFix={!activity && !busy && !planChild && !blocked && canSend(task) &&
              !active.some(t => t.taskId === task.id) && turn.id === last?.id && permissions.files === "write" ? () => {
                const followUp = turn.verification?.status === "blocked"
                  ? "Diagnose the blocked checks using the last test output. Explain the next action in one sentence. Do not change permissions or retry the original task."
                  : "Investigate and fix the failing checks in this task’s worktree. Preserve existing edits and test coverage. Report any remaining failures.";
                if (draft.trim() && draft.trim() !== followUp) return toast.error("Finish your current draft first.");
                changeDraft(followUp);
                requestAnimationFrame(() => message.current?.focus());
              } : undefined} planned={data.delegations.some(d => d.planSource && d.turnId === turn.id)} terminal={terminal} inspect={() => {
                follow.current = true; setSource(undefined); choose(turn.taskId); setActivity(false); setTerminal(true);
              }} reviewCommand={approval ? () => selectCommand(approval.id) : undefined} turn={turn} retry={retry} agent={byId.get(turn.agent)!} helper={helpers.has(turn.taskId)}
              save={save} busy={busy || (!pending(turn) && !!turn.verification && active.some(t => t.taskId === turn.taskId))} activity={activity} onMission={onMission} />
          </article>;
        })}
      </div>
    </div>

    {!activity && planChild && <p className="border-t p-3 text-center text-xs text-muted-foreground">
      One approved run. Return to the parent task to review the plan or start a new task for follow-up work.
    </p>}
    {!activity && !planChild && <div className="mx-auto max-h-[48dvh] w-full max-w-3xl shrink-0 overflow-y-auto px-3 pb-4 md:px-7">
      {!preview.local && !preview.warning && !!held.size && <p role="status" className="mb-2 max-h-[12dvh] overflow-y-auto text-xs text-muted-foreground wrap-anywhere">
        {Array.from(held, ([reason, names]) => names.join(", ") + " (" + reason + ")").join(". ")}. New messages will queue.
      </p>}
      {runner === "native" && <NativeSession key={task.id} task={task} data={data} busy={busy || unavailable || !canSend(task)} save={save}
        pending={active.some(turn => turn.taskId === task.id)} />}
      {parallel}
      <RouteBar task={task} codex={members.some(member => member.provider === "codex")} preview={preview}
        save={save} busy={busy || unavailable || !canSend(task)} lookup={() => void send(true)} />
      <form className="@container rounded-xl border focus-within:border-ring" onSubmit={e => { e.preventDefault(); void send(); }}>
        {personal && runner === "native" && data.project && !busy && canSend(task) && !data.delegations.some(d => d.childTaskId === task.id) &&
          <SkillPicker thread={current.id} taskId={task.id} project={data.project} draft={draft}
            changeDraft={changeDraft} focus={() => message.current?.focus()} />}
        {editsEnabled && defaultEdits && data.routing && agent && /^commando$/i.test(agent.name) &&
          <p className="px-3 pt-2 text-xs text-muted-foreground">
            {data.autoForge && task.control?.state === "agent"
              ? "Commando can assign implementation to Forge in this chat. Turn off edits for read-only replies."
              : "Commando will work directly. Automatic assignment needs an active Forge with project access and agent control."}
          </p>}
        <Textarea ref={message} aria-label="Message" maxLength={16000} readOnly={busy || unavailable || !canSend(task)} value={draft}
          onChange={e => changeDraft(e.target.value)} placeholder={agent && /^forge$/i.test(agent.name) ? "What should Forge do?" : "Message " + current.name + "…"}
          className="max-h-[24dvh] min-h-14 resize-none border-0 shadow-none focus-visible:ring-0 dark:bg-transparent"
          onKeyDown={e => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault(); void send();
            }
          }} />
        <div className="flex min-w-0 items-center gap-2 px-2.5 pb-2 text-xs text-muted-foreground">
          {preview.local ? <span className="mr-auto">No model call</span> : agent ? <>
            {agent.provider === "compatible" ? <><Cpu className="size-3.5" />Chat only</> :
              <span title={task.worktree?.path ?? data.project ?? agent.folder} className="flex min-w-0 items-center gap-1">
                <Folder className="size-3.5 shrink-0" /><span className="truncate">{sharedName ?? (!secondary && agent.folder.endsWith(agent.id) ? "Agent workspace" : (data.project ?? agent.folder).split("/").pop() || "/")}</span>
                {canUseMac && !task.native && <label className="flex shrink-0 cursor-pointer items-center gap-1.5 px-1 py-1">
                  <input type="checkbox" checked={!!mac} disabled={busy || active.some(t => t.taskId === task.id)}
                    onChange={e => setAccessChoice({ task: task.id, mac: e.target.checked })} />
                  Mac access
                </label>}
                {canEdit ? <label className="flex shrink-0 items-center gap-1.5 py-1">
                  <input type="checkbox" disabled={busy} checked={editsEnabled}
                    onChange={e => toggleEdits(e.target.checked)} /> Allow edits
                </label> : writeGrant && data.project
                  ? <ProjectTrust folderOnly={data.folderOnly} key={writeGrant} agent={agent} project={data.project} writeGrant={writeGrant} busy={busy} save={save} />
                  : canUseMac && !task.native ? null :
                    <span className="shrink-0">{mac ? "· Mac access" : permissions.files === "write" ? "· Review first" : "· Read only"}</span>}
              </span>}
            {access?.internet && <span title="Web search and npm downloads enabled" aria-label="Internet enabled" role="img"><Globe className="size-3.5" /></span>}
            {!task.native?.direct && access?.verify && permissions.files === "write" && <span title="Automatic Docker tests enabled" aria-label="Automatic tests enabled" role="img"><FlaskConical className="size-3.5" /></span>}
            <span className="ml-auto hidden shrink-0 font-mono @lg:inline" title={agent.dailyLimit === null ? "Runs today (UTC) · No daily limit" : "Runs used today (UTC)"}>
              {agent.runsToday}{agent.dailyLimit === null ? (agent.runsToday === 1 ? " run" : " runs") : "/" + agent.dailyLimit} today
            </span>
          </> : <span className="mr-auto flex min-w-0 items-center gap-1 truncate"><ChevronsRight className="size-4" />{members.length} replies per message</span>}
          <Button type="submit" className="ml-auto @lg:ml-0" aria-label="Send message" title={!preview.local && !writeGrant && !defaultEdits && permissions.files === "write" ? "Review workspace write" : "Send message"} size="icon" disabled={busy || unavailable || !canSend(task) || !draft.trim() || !!preview.warning || (blocked && !preview.local)}><ArrowUp /></Button>
        </div>
      </form>
      {agent?.provider === "codex" && data.personal && data.project && <div className="mt-1 flex min-w-0 items-center">
        <TaskLocation key={JSON.stringify([task.id, task.worktree?.base, task.worktree?.state, task.worktree?.delivery?.number, task.latestTurnId])}
          task={task} project={data.project} write={permissions.files === "write"} />
      </div>}
    </div>}
    {pr && <PRReview request={pr} cancel={() => reviewPR(undefined)} submit={operation => {
      reviewPR(undefined);
      if (operation.taskId !== task.id || operation.prompt !== draft.trim() || pr.project !== data.project) {
        toast.error("Task or message changed. Review again.");
        return;
      }
      void submit(operation);
    }} />}
    {writeReview}
  </section>;
}

// Survive unmounting the conversation when switching between shared cards.
let sharedDrafts: Record<string,string> = {};

export function Residents({ cards, updated, embedded, shared, roster = [], refreshRoster, cloud, onClose, onMission, initial }: Props) {
  const [adding, add] = useState(false);
  const [selectedFolder, selectFolder] = useState(initial?.project ?? "");
  const [thread, setThread] = useState(initial?.thread ?? "");
  const [project, setProject] = useState<string | undefined>(initial?.project);
  const destination = useRef<{ thread: string; id: string } | undefined>(
    initial && { thread: initial.thread, id: initial.taskId });
  const [terminal, setTerminal] = useState(false);
  const [history, browse] = useState<{ thread: string; project?: string }>();
  const [navigation, navigate] = useState(0);
  const [linkedTurn, setLinkedTurn] = useState<string>();
  function select(thread: string, id?: string, folder?: string, turnId?: string) {
    if (shared && folder) selectFolder(folder);
    navigate(n => n + 1);
    if (turnId || !id) setTerminal(false);
    // Selecting a sibling in the current project does not change the fetch URL.
    // Handle that selection directly so the old conversation cannot stay visible.
    if (id && snapshot?.thread === thread && snapshot.project === project && snapshot.data.project === folder && snapshot.data.tasks.some(t => t.id === id)) {
      destination.current = undefined;
      setThread(thread);
      choose(snapshot.data.tasks[0].id, id);
      setLinkedTurn(turnId);
      return;
    }
    setLinkedTurn(turnId);
    destination.current = id ? { thread, id } : undefined;
    setProject(folder);
    setThread(thread);
    if (id) reload(n => n + 1);
  }
  const [snapshot, update] = useState<{ thread: string; project?: string; data: Snapshot }>();
  const [editor, edit] = useState<Editor>();
  const [configuring, configure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, report] = useState("");
  const [refresh, reload] = useState(0);
  const [drafts, setDrafts] = useState<Record<string, string>>(() => shared ? sharedDrafts : {});
  // Each project has its own General task, even when the agent stays the same.
  const [selections, setSelections] = useState<Record<string, string>>({});
  const data = snapshot?.data;
  const agents = data?.agents.filter(a => !a.chat) ?? [];
  const sharedFolder = selectedFolder || data?.projects?.find(p=>p.group==="Workspace")?.folder || "";
  const labeledRoster = roster.map(row=>({...row,projectLabel:data?.projects?.find(p=>p.folder===row.project)?.name}));
  const current = data && [...data.agents, ...data.rooms].find(item => item.id === thread);
  const historyAgent = data?.agents.find(a => a.id === history?.thread);
  const general = data?.tasks[0];
  const task = general && data?.tasks.find(t => t.id === (selections[general.id] || general.id));
  const choose = (project: string, id: string) => setSelections(old => ({ ...old, [project]: id }));

  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      let delay = 5000;
      try {
        const result = await request<Snapshot>(thread, undefined, project);
        if (disposed) return;
        // A linked task belongs to the destination agent’s project. Resolve
        // it against the fresh snapshot and keep the source selection intact.
        const target = destination.current?.thread === thread && destination.current.id;
        if (target) {
          destination.current = undefined;
          if (result.tasks.some(t => t.id === target)) {
            const project = result.tasks[0].id;
            setSelections(old => ({ ...old, [project]: target }));
          } else {
            toast.error("The linked task is unavailable in the current workspace.");
            setThread(""); setProject(undefined); setLinkedTurn(undefined); setTerminal(false);
            if (embedded) report("Reopen the task from Active sessions.");
            return;
          }
        }
        // The host canonicalizes newly approved paths and falls back to the
        // primary project if a grant was revoked in another window.
        const resolved = project ? result.project ?? undefined : undefined;
        if (resolved !== project) setProject(resolved);
        edit(old => old && !old.group && old.agent && old.project !== result.project ? undefined : old);
        update({ thread, project: resolved, data: result });
        report("");
        if (result.turns.some(pending) || result.delegations.some(pending) || result.tasks.some(t=>t.transfer && t.transfer.stage!=="done")) delay = 1250;
      } catch (e) {
        if (!disposed) report(describe(e));
      } finally {
        if (!disposed) timer = setTimeout(poll, delay);
      }
    }
    void poll();
    return () => { disposed = true; clearTimeout(timer); };
  }, [thread, project, refresh, embedded]);

  const revision = task?.control?.revision;
  const mine = snapshot?.thread === thread && snapshot.project === project && task?.control?.mine;
  const controlledProject = data?.project;
  const taskId = task?.id;
  useEffect(() => {
    if (!mine || revision == null || !taskId || !controlledProject) return;
    const timer = setInterval(() => {
      void request(thread, { action: "renewControl", taskId, thread, project: controlledProject, controlRevision: revision })
        .catch(() => reload(n => n + 1));
    }, 10000);
    return () => clearInterval(timer);
  }, [mine, revision, taskId, thread, controlledProject]);

  const save: Save = async (operation, onCreated) => {
    if (busy) return false;
    setBusy(true);
    try {
      const scoped = data?.project && [
        "send", "retry", "newTask", "checkpoint", "reasoning", "resetNative", "remember", "editFact", "forget", "acceptMemory", "dismissMemory", "shareMemory", "rate",
      ].includes(operation.action) ? { ...operation, project: data.project } : operation;
      const result = await request<{ id: string }>(thread, scoped);
      if (operation.action === "chat") { select(result.id, undefined, operation.project); refreshRoster?.(); }
      if (operation.action === "create" || operation.action === "group") select(result.id, undefined, operation.action==="create" && shared ? operation.profile.folder : undefined);
      if (["organizeTask", "newTask", "checkpoint", "send", "retry", "coordinate", "chooseHost", "handoff", "disconnectRepository"].includes(operation.action)) refreshRoster?.();
      if (operation.action === "send" && (operation.alongside || operation.independent) && data) choose(data.tasks[0].id, result.id);
      if (operation.action === "newTask") { onCreated?.(result.id); choose(operation.generalId, result.id); }
      if (operation.action === "settings") {
        configure(false);
        update(prev => prev && { ...prev, data: { ...prev.data, settings: operation.settings } });
        toast.success("Runtime settings saved", { position: "top-center", duration: 1800 });
      }
      if (operation.action === "edit") toast.success("Agent settings saved", { position: "top-center", duration: 1800 });
      if (operation.action === "create" || operation.action === "group" || operation.action === "edit") edit(undefined);
      reload(n => n + 1);
      return true;
    } catch (e) {
      toast.error(describe(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const create = () => edit({ group: false, tab: "profile" });
  const newAgent = <Button onClick={create} size="sm"><Plus />New agent</Button>;
  return <div className="flex h-full w-full flex-col bg-background text-sm text-foreground">
    {error && <p role="alert" className="px-4 py-2 text-center text-destructive">{error}</p>}
    {embedded && !thread && <Button onClick={onClose}>Back to sessions</Button>}
    <div className="flex min-h-0 flex-1">
      {!embedded && <aside className={cn("flex w-full shrink-0 flex-col border-r bg-sidebar md:w-64", thread && "hidden md:flex")}>
        <div className={cn("app-drag flex h-16 shrink-0 items-center justify-between px-3", (!cloud || shared) && "pt-6")}>
          <Button variant="ghost" size="sm" onClick={onClose}><ArrowLeft />Agent Deck</Button>
          {!!agents.length && <Button size="icon" variant="ghost" title="New agent" aria-label="New agent" onClick={create}><Plus /></Button>}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
          {shared && data?.projects && <div className="mb-3 flex gap-1">
            <ProjectSelect projects={data.projects} value={sharedFolder} busy={busy}
              choose={folder => { select(""); selectFolder(folder); }} />
            <Button size="icon" variant="ghost" aria-label="New project" onClick={() => add(true)}><Plus /></Button>
          </div>}
          <h2 className="mb-3 flex items-center gap-2 px-2 text-sm font-medium"><Bot className="size-4" />Agents</h2>
          {!data && !error && <Skeleton className="h-11 w-full" />}
          {data && !agents.length && <div className="space-y-3 px-2">
            <p className="text-xs leading-relaxed text-muted-foreground">Give an agent a role and a workspace. Its history stays here between runs.</p>
            <div className="md:hidden">{newAgent}</div>
          </div>}
          {agents.map(agent => {
            const rows = labeledRoster.filter(row => row.thread === agent.id && agent.projects.includes(row.project) && (!shared || row.project === sharedFolder));
            const live = rows.filter(working);
            const latest = live[0] ?? rows.find(row => row.updatedAt && !row.archived);
            return <div key={agent.id}><Button variant="ghost" aria-pressed={agent.id === thread}
            className="h-auto w-full justify-start gap-2 px-2 py-1.5 text-left aria-pressed:bg-sidebar-accent [&_.buddy]:size-9"
            disabled={busy || (shared && !sharedFolder)} onClick={async () => {
              if (shared && !await openProject(agent,sharedFolder,save)) return;
              if (latest) select(agent.id, latest.taskId, latest.project);
              else select(agent.id, undefined, shared ? sharedFolder : undefined);
            }}>
            <Companion id={agent.id} active={live.some(row => row.status === "running")} />
            <span className="grid min-w-0 flex-1">
              <span className="truncate">{agent.name}</span>
              <span className="truncate text-xs font-normal text-muted-foreground" title={holdReason(agent) || undefined}>
                {holdReason(agent, true) || (live.length ? live.length + " active" : providers[agent.provider])}
              </span>
            </span>
            {agent.nextRun && <CalendarClock className="size-3.5 text-muted-foreground" />}
          </Button>
          <TaskLinks rows={rows} expanded={thread === agent.id || !thread} history={() => browse({ thread: agent.id })}
            selected={thread === agent.id ? task?.id : undefined}
            open={row => select(row.thread, row.taskId, row.project)} />
          </div>; })}
          {data && !!agents.length && <section className="mt-6 border-t pt-4">
            <div className="mb-2 flex items-center justify-between pl-2">
              <h2 className="flex items-center gap-2 font-medium"><Users className="size-4" />Groups</h2>
              {agents.length >= 2 && <Button size="icon-sm" variant="ghost" title="New group" aria-label="New group" onClick={() => edit({ group: true })}><Plus /></Button>}
            </div>
            {!data.rooms.length && <p className="px-2 text-xs leading-relaxed text-muted-foreground">
              {agents.length < 2 ? "Add another agent to start a group chat." : "Start a conversation with multiple agents."}
            </p>}
            {data.rooms.map(room => <Button className="w-full justify-start aria-pressed:bg-sidebar-accent" key={room.id} variant="ghost"
              aria-pressed={thread === room.id} onClick={() => select(room.id)}>
              <span className="truncate">{room.name}</span><span className="ml-auto font-mono text-xs text-muted-foreground">{room.members.length}</span>
            </Button>)}
          </section>}
        </div>
        {data && <HostPicker host={data.host} />}
        <Button variant="ghost" className="mx-3 mb-2 justify-start" disabled={!data} onClick={() => configure(true)}>
          <Settings2 />Runtime settings
        </Button>
        <footer className="space-y-2 border-t p-4 text-xs text-muted-foreground">
          <div className="flex items-center gap-2">
            {cloud ? <Cloud className="size-4" /> : <Laptop className="size-4" />}
            <span className="truncate" title={data?.host.name}>{data?.host.name || (cloud ? "Cloud host" : "Local host")}</span>
            <span className="ml-auto flex shrink-0 items-center gap-1.5">
              <span className={cn("size-1.5 rounded-full", data?.online && !error ? "bg-chart-2" : "bg-muted-foreground")} />
              {error ? "Disconnected" : !data ? "Connecting" : data.online ? "Worker online" : data.expected ? "Worker offline" : "Idle"}
            </span>
          </div>
          {data?.host.outbound && <p>Outbound worker</p>}
          {data && !error && <div className="flex justify-between tabular-nums">
            <span>{data.capacity.running}/{data.settings.maxConcurrent} running</span>
            <span>{data.capacity.queued} queued</span>
          </div>}
          {data?.online && !error && (data.capacity.pressure || data.capacity.memoryLimited) && <p role="status">
            {data.capacity.pressure === "elevated" ? "Elevated memory pressure · Gradual starts" : "Low memory · New runs paused"}
          </p>}
        </footer>
      </aside>}
      {thread ? current && snapshot?.thread === thread && snapshot.project === project && general && task ? <Conversation embedded={embedded} card={cards?.find(c => c.key === task.id)} updated={updated} refreshCard={refreshRoster} key={general.id + navigation} terminal={terminal} setTerminal={setTerminal}
        history={roster.some(r => r.thread === thread && r.project === data?.project)
          ? () => browse({ thread, project: snapshot.data.project ?? undefined }) : undefined}
        current={current} chooseProject={folder => { if (shared) selectFolder(folder); setLinkedTurn(undefined); setProject(folder); }} data={snapshot.data} task={task} choose={id => choose(general.id, id)}
        edit={(tab, jump) => edit({ group: false, agent: current as Resident, project: snapshot.data.project, tab, jump })} save={save} busy={busy}
        onMission={onMission && ((text, folder) => onMission(text, snapshot.data.project ?? folder))} visit={select} linkedTurn={linkedTurn} back={embedded ? onClose : () => select("")} draft={drafts[task.id] || ""}
        changeDraft={(value, destination) => {
          const patch = destination ? { [task.id]: "", [destination]: value } : { [task.id]: value };
          if (shared) {
            sharedDrafts = {...sharedDrafts, ...patch};
            setDrafts(sharedDrafts);
          } else setDrafts(old => ({ ...old, ...patch }));
        }} />
        : <section className="p-4"><Button variant="ghost" onClick={embedded ? onClose : () => select("")}><ArrowLeft />{embedded ? "Back to sessions" : "All agents"}</Button>
          {!error && <Skeleton className="mt-4 h-12 w-52" />}</section>
        : <section className="hidden flex-1 flex-col items-center justify-center gap-4 px-6 text-center md:flex">
          {data && <>
            <Companion id="resident" />
            <h1 className="text-2xl font-semibold tracking-tight">{agents.length ? "Choose an agent" : "Create your first agent"}</h1>
            <p className="max-w-sm leading-relaxed text-muted-foreground">
              {agents.length ? "Pick a chat from the sidebar or give another agent its own role." :
                "Keep a conversation, save project notes and schedule recurring work while your host is online."}
            </p>
            {newAgent}
          </>}
        </section>}
    </div>
    {shared && adding && <NewProject repositories={data?.repositories} close={() => add(false)} created={folder => {
      add(false); select(""); selectFolder(folder); reload(n => n+1); refreshRoster?.();
    }} />}
    {historyAgent && <TaskHistory owner={historyAgent.name} project={history?.project}
      rows={labeledRoster.filter(r => r.thread === historyAgent.id && historyAgent.projects.includes(r.project) && (!shared || r.project===sharedFolder))}
      busy={busy} save={save} selected={task?.id} close={() => browse(undefined)}
      open={row => { browse(undefined); setTerminal(false); select(row.thread, row.taskId, row.project); }} />}
    {configuring && data && <Dialog open onOpenChange={open => { if (!busy) configure(open); }}>
      <DialogContent className="max-h-[94dvh] overflow-y-auto sm:max-w-md">
        <RuntimeForm settings={data.settings} save={save} busy={busy} />
      </DialogContent>
    </Dialog>}
    {editor && data && <Dialog open onOpenChange={open => { if (!open && !busy) edit(undefined); }}>
      <DialogContent className="max-h-[94dvh] overflow-y-auto sm:max-w-lg">
        {editor.group ? <GroupForm agents={data.agents.filter(a => !a.chat)} save={save} busy={busy} /> :
          <AgentForm routing={data.routing} paired={!!data.projects?.some(p=>p.folder===sharedFolder && p.projectId && data.mac?.grants.includes(p.projectId))} defaultEdits={data.defaultEdits} sharedFolder={shared ? sharedFolder : undefined} personal={data.personal} settings={data.settings} agent={editor.agent} initial={editor.tab} cloud={cloud} save={save} busy={busy}
            secondary={!!editor.project && editor.project !== editor.agent?.folder}
            facts={editor.agent && editor.agent.id === thread && editor.agent.folder === data.agents.find(a => a.id === thread)?.folder &&
              <ProjectFacts data={data} busy={busy} save={save} jump={turn => { edit(undefined); editor.jump?.(turn); }} />} />}
      </DialogContent>
    </Dialog>}
  </div>;
}
