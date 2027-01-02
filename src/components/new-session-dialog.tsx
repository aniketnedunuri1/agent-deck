"use client";

import * as React from "react";
import { toast } from "sonner";
import { NewProject, projectGroups, ProjectIcon } from "./shared-sidebar";
import { HostChoice } from "./execution-host";
import type { Execution, Routing, SharedProject } from "@/lib/residents";
import { Companion } from "./party";
import { Folder, History, Sparkles, CodeXml, FlaskConical, Monitor, ListChecks, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectGroup, SelectLabel, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PromptInput } from "./prompt-input";
import { resolveMode, previewUrl } from "../../scripts/qa-plan.mjs";
import { reviewModes, teamAgents, type ReviewMode, type TeamAgent } from "@/lib/teams";
import { teamRequest } from "./team-tasks";
import { AgentMark } from "@/components/deck";
import { act, desktop, refocusApp, shortPath, type ClientSession } from "@/lib/client";
import { AGENTS, agentInfo, type AgentId } from "@/lib/types";

const TAKES_PROMPT: AgentId[] = ["claude", "codex", "gemini"];

const modeIcons = {auto: Sparkles, code: CodeXml, testing: FlaskConical, browser: Monitor, full: ListChecks};

function Toggle({checked, change, children}: {
  checked: boolean; change: (value:boolean)=>void; children: React.ReactNode;
}) {
  return <label className="flex cursor-pointer items-center gap-2 text-xs font-medium">
    {children}
    <input type="checkbox" className="task-switch" checked={checked} onChange={e=>change(e.target.checked)}/>
  </label>;
}

export function NewSessionDialog({
  open,
  onOpenChange,
  installed: providers,
  recentDirs: roots,
  sessions,
  initialFolder,
  home: root,
  defaultAgent,
  onLaunched,
  shared: deck,
  startTeam,
  onTeam,
}: {
  shared?: Routing & { defaultEdits?: boolean; projects: SharedProject[]; local?: {installed: AgentId[]; home:string; recentDirs:string[]};
    refresh: () => void; start: (project: string, provider: AgentId, prompt: string, review: boolean, useDefaultEdits: boolean, execution: Execution | undefined, requestId: string) => Promise<void> };
  open: boolean;
  onOpenChange: (o: boolean) => void;
  installed: AgentId[];
  recentDirs: string[];
  sessions: ClientSession[];
  initialFolder?: string;
  home: string;
  defaultAgent?: AgentId;
  onLaunched: (launchId: string) => void;
  startTeam: boolean;
  onTeam: (id: string) => void;
}) {
  // Remounted on each open (keyed by the parent), so these initialisers act as "reset on open".
  const [where, setWhere] = React.useState<"shared" | "window" | "tab">(deck && !startTeam ? "shared" : "tab");
  const shared = where === "shared" ? deck : undefined;
  const local = !shared ? deck?.local : undefined;
  const installed = local?.installed ?? providers;
  const home = local?.home ?? root;
  // The shared dashboard loads only installed tools. Ask the Mac for its
  // session folders once per dialog, only when entering standalone mode.
  const [macRecents, setMacRecents] = React.useState<{recentDirs:string[]; lastDir?:string} | null>();
  const standalone = !!local;
  React.useEffect(() => {
    if (!standalone || macRecents !== undefined) return;
    const controller = new AbortController();
    fetch("/api/meta", { cache: "no-store", signal: controller.signal })
      .then(response => response.ok ? response.json() : null)
      .then(data => setMacRecents(data))
      .catch(() => { if (!controller.signal.aborted) setMacRecents(null); });
    return () => controller.abort();
  }, [standalone, macRecents]);
  const recentDirs = local ? macRecents?.recentDirs ?? local.recentDirs : roots;
  const [team, setTeam] = React.useState(startTeam);
  const [mode, setMode] = React.useState<ReviewMode>("auto");
  const [preview, setPreview] = React.useState("");
  const [autoFix, setAutoFix] = React.useState(false);
  const [reviewChoice, setReviewChoice] = React.useState<TeamAgent>();
  const available = teamAgents.filter(id => installed.includes(id));
  const [choice, setChoice] = React.useState<AgentId | "auto">(defaultAgent ?? "auto");
  // Never treat a catalog name as a Mac path or send a picked path to the catalog.
  const [selection, selectProject] = React.useState<{path?:string; query?:string}>();
  const project = shared?.projects.find(p=>selection ? p.folder===selection.path : p.group==="Workspace");
  const localFolder = React.useState<string>();
  const [folder, setFolder] = localFolder;
  const [prompt, setPrompt] = React.useState("");
  // Freeze the suggestion while the user types, even if a different chat becomes active.
  const [history] = React.useState(() => [...sessions].sort((a,b) => b.updatedAt - a.updatedAt));
  const suggestedFolder = local ? macRecents?.lastDir : initialFolder ?? history.find(s => s.cwd)?.cwd ?? recentDirs[0];
  const cwd = shared ? project?.name ?? selection?.query ?? "" : folder ?? shortPath(suggestedFolder, home);
  const plan = resolveMode(mode, prompt) as Exclude<ReviewMode,"auto">;
  const browser = plan === "browser" || plan === "full";
  const invalidUrl = browser && !!preview.trim() && !previewUrl(preview.trim());
  const hasPrompt = !!prompt.trim();
  const eligible: AgentId[] = team ? available : hasPrompt ? installed.filter(id => TAKES_PROMPT.includes(id)) : installed;
  const recent = history.find(s => s.cwd && shortPath(s.cwd,home) === cwd && eligible.includes(s.agent));
  const automatic = recent?.agent ?? eligible[0];
  const auto = choice === "auto" || !installed.includes(choice) || (team && !available.some(a=>a===choice));
  const agent = auto ? automatic : choice;
  const reviewer = shared ? agent : reviewChoice ?? available.find(a=>a!==agent) ?? available[0];
  const takesPrompt = !!agent && TAKES_PROMPT.includes(agent);
  const [readOnly, setReadOnly] = React.useState(false);
  const [execution, setExecution] = React.useState<Execution>();
  const creation = React.useRef<{payload:string; id:string} | null>(null);
  const offerEdits = execution !== "local" && !!shared?.defaultEdits && agent === "codex" && !team && hasPrompt;
  const [busy, setBusy] = React.useState(false);

  const [adding, add] = React.useState(false);

  const [picking, setPicking] = React.useState(false);
  const paired = !!project?.projectId && !!shared?.mac?.grants.includes(project.projectId);
  const canLaunch = (!shared?.routing || execution==="cloud" || (execution==="local" && paired)) && (!shared || (!!project && !project.repository?.revoked)) && !!agent && !busy && !picking && !!cwd.trim() &&
    (team ? hasPrompt && !!reviewer && (!!shared || !invalidUrl) : !hasPrompt || takesPrompt);
  const pickMacFolder = async () => {
    setPicking(true);
    try {
      const start = cwd.trim() || "~";
      // In the desktop app use the native sheet; in a browser, the server shows macOS's picker.
      const d = desktop();
      const picked = d
        ? await d.pickFolder(start.replace(/^~(?=$|\/)/, home))
        : (await act({ action: "pick-folder", start })).path;
      if (picked) setFolder(shortPath(picked.replace(/\/$/, "") || "/", home));
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setPicking(false);
    }
  };

  const chooseHost = (host: Execution) => {
    if (host === "local" && deck?.local && !paired) {
      if (!local) setWhere("tab");
      setExecution(undefined);
      return;
    }
    setWhere("shared");
    setExecution(host);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canLaunch || !agent) return;
    setBusy(true);
    try {
      if (shared) {
        if (project) {
          const payload=JSON.stringify([project.folder,agent,prompt.trim(),team,offerEdits && !readOnly,execution]);
          if (creation.current?.payload !== payload) creation.current={payload,id:crypto.randomUUID()};
          await shared.start(project.folder,agent,prompt.trim(),team,offerEdits && !readOnly,execution,creation.current.id);
        }
        return;
      }
      if (team) {
        const {task} = await teamRequest({action:"start",builder:agent,reviewer,mode,autoFix,preview:browser ? preview.trim() : undefined,cwd:cwd.trim(),prompt:prompt.trim()});
        onOpenChange(false);
        onTeam(task.id);
        return;
      }
      const r = await act({ action: "launch", agent, cwd: cwd.trim(), prompt: prompt.trim(), where });
      toast(`Starting ${agentInfo(agent).label}…`, { description: "The chat will open here when Ghostty connects." });
      refocusApp();
      onOpenChange(false);
      onLaunched(r.launchId);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <><Dialog open={open && !adding} onOpenChange={value => { if (!busy) onOpenChange(value); }}>
      <DialogContent className="task-launcher max-h-[94dvh] overflow-hidden p-0 sm:max-w-[540px]"
        onOpenAutoFocus={e => {
          e.preventDefault();
          document.getElementById("prompt")?.focus();
        }}>
        <form onSubmit={submit} className="flex max-h-[94dvh] min-w-0 flex-col">
          <DialogHeader className="flex-row items-center justify-between border-b py-3 pr-12 pl-4">
            <DialogTitle className="flex items-center gap-2">
              <Companion id="task" />
              {team ? "New team task" : "New task"}
            </DialogTitle>
            <DialogDescription className="sr-only">{team ? "The builder works in this folder, then the reviewer checks its work." : "Enter a task or leave the message blank to start a chat."}</DialogDescription>
            <Toggle checked={team} change={value=>{ if (value && where==="window") setWhere("tab"); setTeam(value); }}><span className="sr-only">Add </span>Reviewer</Toggle>
          </DialogHeader>
          <div className="min-h-0 space-y-5 overflow-y-auto px-5 py-5">
          {deck?.routing && <HostChoice value={local ? "local" : execution} change={chooseHost}
            available={paired || (!!deck.local && !project?.repository)} busy={busy || picking}/>}
          <PromptInput agent={agent} shared={!!shared}
            id="prompt"
            aria-label={team ? "Team task" : "First message (optional)"}
            required={team}
            maxLength={!shared && team ? 32000 : undefined}
            value={prompt}
            onChange={e => setPrompt(e.target.value)}
            placeholder={team ? "What should the team work on?" : "Describe a task or leave blank to start a chat"}
            className="max-h-48 min-h-24 resize-y p-3"
            onKeyDown={e => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }
            }}
          />
          <div className="grid gap-1.5">
            <div className="flex items-center justify-between">
              <Label htmlFor="cwd">Folder</Label>
              {shared && <button type="button" className="ml-auto mr-2 text-xs font-medium text-primary" onClick={() => add(true)}>New project</button>}
              {(local || recentDirs.length > 0) && <Select key={local ? "mac" : "catalog"} value="" onValueChange={d=>shared ? selectProject({path:d}) : setFolder(shortPath(d,home))}>
                <SelectTrigger aria-label="Recent folders" className="task-recent"><History/> Recent</SelectTrigger>
                <SelectContent className="task-options max-w-[min(420px,85vw)]" position="popper" align="end" collisionPadding={12}>
                  {!recentDirs.length && <SelectItem disabled value="empty">
                    {macRecents === undefined ? "Loading folders…" : macRecents === null ? "Couldn’t load recent folders" : "No recent folders"}
                  </SelectItem>}
                  {shared ? projectGroups(shared.projects).map(({label,items})=><SelectGroup key={label}>
                    <SelectLabel>{label}</SelectLabel>
                    {items.map(p=><SelectItem key={p.folder} value={p.folder}>
                      <ProjectIcon github={!!p.repository}/><span className="wrap-anywhere">{p.name}</span>
                    </SelectItem>)}
                  </SelectGroup>) : recentDirs.map(d=><SelectItem key={d} value={d}>
                    <Folder/><span className="break-all">{shortPath(d,home)}</span>
                  </SelectItem>)}
                </SelectContent>
              </Select>}
            </div>
            <div className="relative">
              <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2"><ProjectIcon github={!!project?.repository}/></span>
              <Input id="cwd" list={shared ? "shared-folders" : undefined} autoComplete="off" value={cwd} onChange={e=>{
                const query=e.target.value;
                if (shared) selectProject({query,path:shared.projects.find(p=>p.name===query)?.folder});
                else setFolder(query);
              }} placeholder={shared ? "Search connected projects" : "~/Documents/project"} className="h-10 pr-20 pl-9 font-mono md:text-xs"/>
              {shared && <datalist id="shared-folders">{roots.map(name => <option value={name} key={name} />)}</datalist>}
              <button type="button" className="absolute inset-y-1 right-1 rounded-md px-3 text-xs font-medium text-primary hover:bg-accent"
                onClick={() => shared ? add(true) : void pickMacFolder()} disabled={picking || busy}>Browse</button>
            </div>
            {project?.repository && <p className="text-xs text-muted-foreground wrap-anywhere">{project.repository.name} · {project.repository.revoked ? "Disconnected" : "Base "+project.repository.branch}</p>}
            {shared && !project && cwd && <p className="text-xs text-muted-foreground">Choose a connected folder or use Browse to add one.</p>}
            {paired && <p className="text-xs text-muted-foreground">Local · {!shared?.mac?.online ? "Offline" :
              shared.mac.capabilities.find(c=>c.projectId===project?.projectId && c.provider===agent)?.files==="write" ? "Edits require review" :
              shared.mac.capabilities.some(c=>c.projectId===project?.projectId && c.provider===agent) ? "Read only" : "Provider unavailable"}</p>}
            {local && <p className="text-xs text-muted-foreground">This session stays on your Mac and won’t appear on your phone.</p>}
          </div>

          {!team && <div className="grid gap-1.5">
            <Label>Agent</Label>
            <div className="flex flex-wrap gap-1.5">
              {eligible.length > 0 && (
                <button type="button" aria-pressed={auto} onClick={()=>setChoice("auto")}
                  className="h-9 rounded-md border px-3 text-sm hover:bg-accent aria-pressed:border-primary aria-pressed:bg-accent">
                  Auto{automatic && ` · ${agentInfo(automatic).label}`}
                </button>
              )}
              {AGENTS.filter(a => (team ? eligible : installed).includes(a.id)).map(a => (
                <button type="button" key={a.id} aria-pressed={!auto && agent === a.id}
                  onClick={()=>setChoice(a.id)}
                  className="flex h-9 items-center gap-2 rounded-md border px-2.5 text-sm hover:bg-accent aria-pressed:border-primary aria-pressed:bg-accent">
                  <AgentMark agent={a.id}/>{a.label}
                </button>
              ))}
            </div>
            {agent && !takesPrompt && hasPrompt && <p className="text-xs text-muted-foreground">
              Clear the message to open {agentInfo(agent).label}, or choose an agent that accepts a first message.
            </p>}
            {!agent && !team && <p className="text-xs text-muted-foreground">{installed.length
              ? "None of the installed agents accept a first message. Clear it to start a chat."
              : "No installed agents detected yet."}</p>}
            {auto && automatic && <p className="text-xs text-muted-foreground">
              {recent ? "Using the last compatible agent in this folder." : "Using the first compatible agent available."}
            </p>}
          </div>}

          {offerEdits && <label className="flex items-center gap-2 rounded-lg bg-muted px-3 py-2.5 text-sm font-medium">
            <input type="checkbox" checked={!readOnly} onChange={e=>setReadOnly(!e.target.checked)}/> Allow edits
          </label>}
          {team && <>
            {available.length ? <div className="grid gap-3 min-[460px]:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor="builder">Builder</Label>
                <Select value={auto ? "auto" : choice} onValueChange={v=>setChoice(v as TeamAgent | "auto")}>
                  <SelectTrigger id="builder" className="w-full" title={auto ? "Uses the last compatible agent in this folder, or the first available." : undefined}><SelectValue/></SelectTrigger>
                  <SelectContent className="task-options" position="popper" align="start">
                    <SelectItem value="auto"><Sparkles/> Auto · {automatic && agentInfo(automatic).label}</SelectItem>
                    {available.map(a=><SelectItem key={a} value={a}><AgentMark agent={a}/>{agentInfo(a).label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="reviewer">Reviewer</Label>
                <Select disabled={!!shared} value={reviewer} onValueChange={v=>setReviewChoice(v as TeamAgent)}>
                  <SelectTrigger id="reviewer" className="w-full"><SelectValue/></SelectTrigger>
                  <SelectContent className="task-options" position="popper" align="start">
                    {available.map(a=><SelectItem key={a} value={a}><AgentMark agent={a}/>{agentInfo(a).label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              {agent===reviewer && <p className="col-span-full text-xs text-muted-foreground">A separate session reviews the work.</p>}
            </div> : <p>Team tasks require Codex or Claude Code.</p>}

            {shared ? <p className="border-t pt-3 text-xs text-muted-foreground">Two read-only runs on the selected host. A second session checks the first answer against the project. Use the Mac app for local tests and browser QA.</p> : <>
            <div className="grid gap-2 border-t pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label htmlFor="verification">Verification</Label>
                <Select value={mode} onValueChange={v=>setMode(v as ReviewMode)}>
                  <SelectTrigger id="verification" className="w-52 max-sm:w-full">
                    <span className="flex items-center gap-2">
                      {React.createElement(modeIcons[mode])}
                      {reviewModes[mode]}
                      {mode==="auto" && <span className="text-xs text-muted-foreground">· {reviewModes[plan]}</span>}
                    </span>
                  </SelectTrigger>
                  <SelectContent className="task-options" position="popper" align="end" collisionPadding={12}>
                    {Object.entries(reviewModes).map(([value,label])=><SelectItem key={value} value={value}>
                      {React.createElement(modeIcons[value as ReviewMode])}{label}
                    </SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <p aria-live="polite" className="text-xs leading-5 text-muted-foreground">
                {plan==="code" && "Read-only review without automated checks."}
                {plan==="testing" && "Ask the builder for regression tests and run the project suite."}
                {plan==="browser" && "Check desktop and mobile flows in Chrome and save screenshots."}
                {plan==="full" && "Run tests, build, lint, type checks and desktop and mobile browser checks."}
              </p>
              {browser && <>
                <Input aria-label="Local preview URL" aria-invalid={invalidUrl} value={preview} onChange={e=>setPreview(e.target.value)}
                  placeholder="Local preview URL (optional)" className="md:text-sm"/>
                <p className="text-xs text-muted-foreground">{invalidUrl ? "Enter a localhost or loopback URL." :
                  "Leave blank to start Next.js or Vite. Chrome opens signed out."}</p>
              </>}
            </div>
            <div className="flex justify-between">
              <Toggle checked={autoFix} change={setAutoFix}>Fix failures and recheck once</Toggle>
            </div>
            <p className="flex items-center gap-2 text-xs leading-4 text-muted-foreground">
              <ShieldCheck className="size-4 shrink-0"/>Use a trusted folder. Agents and project scripts run on your Mac.
            </p>
            </>}
          </>}
          </div>
          <DialogFooter className="m-0 flex-row flex-wrap items-center justify-end rounded-none px-5 py-3 sm:justify-between">
            {deck && !deck.local ? <span className="text-xs text-muted-foreground">Shared chat</span> : team && !deck ? <span className="hidden text-xs text-muted-foreground sm:block">Runs in the background</span> : <Select value={where} disabled={busy || picking} onValueChange={(v) => {
              if ((v === "shared") !== !!shared) { setExecution(undefined); setChoice("auto"); }
              setWhere(v as typeof where);
            }}>
              <SelectTrigger aria-label="Launch destination" size="sm" className="h-8 w-40 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {deck && <SelectItem value="shared">Shared chat</SelectItem>}
                <SelectItem value="tab">{team ? "Team on this Mac" : "New tab in Ghostty"}</SelectItem>
                {!team && <SelectItem value="window">New Ghostty window</SelectItem>}
              </SelectContent>
            </Select>}
            <div className="flex gap-2">
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button type="submit" disabled={!canLaunch}>
                {team ? "Start team" : hasPrompt ? "Run task" : "Start chat"} <kbd className="hidden border-current/30 bg-transparent text-current sm:inline-flex">⌘ Enter</kbd>
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
    {shared && adding && <NewProject repositories={shared.repositories} close={() => add(false)} created={path => {
      selectProject({path}); shared.refresh(); add(false);
    }} />}</>
  );
}
