"use client";

import * as React from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import { transcriptPaths } from "@/lib/transcript-paths";
import remarkGfm from "remark-gfm";
import { toast } from "sonner";
import { Archive, ArrowLeft, ArrowUp, Sparkles, ChevronRight, Copy, Hash, History, Image as ImageIcon, ImagePlus, Link2, Loader2, OctagonX, ScrollText, SquareArrowOutUpRight, Wrench, X } from "lucide-react";
import { RenameChat, RenameSession } from "./rename-session";
import { ContextMeter } from "./resident-sessions";
import { SessionGraph } from "./session-graph";
import { ShipProject } from "./ship-project";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { PromptInput, PromptText } from "./prompt-input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { AgentMark, StatusPill } from "@/components/deck";
import { act, ago, desktop, refocusApp, shortPath, DISPLAY, displayState, localViewKey, type ClientSession } from "@/lib/client";
import { agentInfo, type ChatItem } from "@/lib/types";
import { cn } from "@/lib/utils";

type Attachment = { bytes?: number; id: string; url: string; name: string; path?: string };
type Pending = { id: string; text: string; images: string[]; at: number; sending: boolean };

const drafts = new Map<string, string>();

export function GhosttyButton({taskId, compact=false}: {taskId:string; compact?:boolean}) {
  const [busy,setBusy]=React.useState(false);
  const [tabs,setTabs]=React.useState<{id:string;name:string}[]>([]);
  const open=desktop()?.openTerminal;
  if (!open) return null;
  async function focus(choice?:string) {
    if (!open || busy) return;
    setBusy(true);
    try {
      const result=await open(taskId,choice);
      setTabs(result.choices ?? []);
      if (result.error) toast.error(result.error);
      if (result.local) toast("Original Mac tab. Shift-click Open terminal for the managed task.");
    } catch { toast.error("Couldn’t open Ghostty. Check Mac Automation permissions."); }
    finally { setBusy(false); }
  }
  return <>
    <Button variant="ghost" size="sm" className="text-muted-foreground" disabled={busy}
      aria-label="Open terminal" title="Open in Ghostty · Shift-click for the shared chat"
      onClick={e=>void focus(e.shiftKey ? "shared" : undefined)}>
      {busy ? <Loader2 className="size-4 animate-spin"/> : <SquareArrowOutUpRight className="size-4"/>}
      {!compact && <span className="@max-[640px]/detail:sr-only">Open terminal</span>}
    </Button>
    <Dialog open={tabs.length>0} onOpenChange={v=>{if (!v) setTabs([]);}}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Choose a Ghostty tab</DialogTitle>
          <DialogDescription>Original tabs stay local. Open the shared chat to continue on your phone.</DialogDescription>
        </DialogHeader>
        <div className="max-h-64 overflow-auto">
          {tabs.map((t,i)=><Button key={t.id} variant="ghost" disabled={busy} className="w-full justify-start"
            onClick={()=>void focus(t.id)}>{i+1}. <span className="truncate">{t.name}</span> · {t.id.slice(-6)}</Button>)}
        </div>
        <DialogFooter><Button disabled={busy} onClick={()=>void focus("shared")}>Open shared chat</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}

export function SessionDetail({
  session: s,
  shared,
  home,
  now,
  onClose,
  onChanged,
  onRead,
}: {
  shared?: {
    parallel?: React.ReactNode; checkoutStatus?: React.ReactNode; delivery?: React.ReactNode; hostChoice?: React.ReactNode; localHost?: boolean; messages: ChatItem[]; draft: string; changeDraft: (value: string) => void;
    busy: boolean; send: (images?: string[], onSent?: () => void) => void;
    closeSession: () => Promise<void>; resume: () => Promise<void>; interrupt?: () => void; openTools: () => void;
    rename: (name: string) => Promise<void>; warning?: string;
    edits?: { enabled: boolean; toggle: (value: boolean) => void };
  };
  session: ClientSession;
  home: string;
  now: number;
  onClose: () => void;
  onChanged: () => void;
  onRead: () => void;
}) {
  const [localItems, setItems] = React.useState<ChatItem[] | null>(null);
  const launchKey = localViewKey(s);
  const draftKey = s.sessionId ? s.key : launchKey;
  const [localDraft, setDraft] = React.useState(() => drafts.get(draftKey) ?? drafts.get(launchKey) ?? "");
  // Retain the draft if the terminal later closes and the chat moves to history.
  React.useEffect(() => {
    if (shared || draftKey === launchKey) return;
    const pendingDraft = drafts.get(launchKey);
    if (pendingDraft && !drafts.has(draftKey)) drafts.set(draftKey, pendingDraft);
    drafts.delete(launchKey);
  }, [shared, draftKey, launchKey]);
  const items = shared?.messages ?? localItems;
  const draft = shared?.draft ?? localDraft;
  const remote = !!shared;
  const [closeTarget, setCloseTarget] = React.useState<ClientSession | null>(null);
  const [closing, setClosing] = React.useState(false);
  const [sending, setSending] = React.useState(false);
  const sendLock = React.useRef(false);
  const [attachments, setAttachments] = React.useState<Attachment[]>([]);
  const [pending, setPending] = React.useState<Pending[]>([]);
  const [dragging, setDragging] = React.useState(false);
  const dragDepth = React.useRef(0);
  const scroller = React.useRef<HTMLDivElement>(null);
  const pinned = React.useRef(true);
  const fileInput = React.useRef<HTMLInputElement>(null);
  const agent = agentInfo(s.agent);
  async function copySession() {
    if (!s.sessionId) return;
    const resume = !shared && agent.resume;
    try {
      await navigator.clipboard.writeText(resume ? resume(s.sessionId) : s.sessionId);
      toast(resume ? "Copied resume command" : "Copied session ID");
    } catch { toast.error("Couldn’t copy to clipboard"); }
  }
  const canResume = !shared && !s.live && !!agent.resume && !!s.sessionId;
  const canMessage = s.live && (shared ? s.agent === "codex" && !shared.busy : !!s.terminalId);
  const resuming = canResume && pending.some(p => now - p.at < 15_000);

  const loadTranscript = React.useCallback(async () => {
    if (remote || !s.hasTranscript) return;
    const r = await fetch(`/api/transcript?key=${encodeURIComponent(s.key)}`);
    const j = await r.json().catch(() => ({ items: [] }));
    if (!r.ok || !Array.isArray(j.items)) return;
    const turns: ChatItem[] = j.items;
    setItems(turns);
    setPending((previous) => previous.filter((p) => !turns.some((it) =>
      it.kind === "user" && (it.ts ?? 0) >= p.at &&
      it.text.trim() === [...p.images.map(() => "[image]"), p.text.trim()].filter(Boolean).join("\n")
    )));
  }, [remote, s.key, s.hasTranscript]);

  // Reload whenever the session's activity timestamp moves.
  React.useEffect(() => {
    // Fetches from the local server; state is only set after it resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadTranscript();
  }, [loadTranscript, s.updatedAt]);

  // While a live chat is open, poll its transcript directly (~1s) instead of waiting
  // for the session list to notice activity. The server only re-parses on file change.
  React.useEffect(() => {
    if (remote || !s.live || !s.hasTranscript) return;
    const t = setInterval(loadTranscript, pending.length ? 600 : 1200);
    return () => clearInterval(t);
  }, [remote, s.live, s.hasTranscript, loadTranscript, pending.length]);

  React.useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [items, pending]);

  const run = async (body: Record<string, unknown>, ok?: string) => {
    try {
      await act({ key: s.key, pid: s.pid, startedAt: s.startedAt, terminalId: s.terminalId, ...body });
      if (ok) toast(ok);
      onChanged();
      return true;
    } catch (e) {
      toast.error((e as Error).message);
      return false;
    }
  };

  const addFiles = (files: File[]) => {
    const images = files.filter((f) => f.type.startsWith("image/"));
    if (files.length && !images.length) toast.error("Only images can be attached");
    if (shared && (!canMessage || images.length + attachments.length > 4 ||
        images.reduce((n,file)=>n+file.size,0) + attachments.reduce((n,a)=>n+(a.bytes ?? 0),0) > 8*1024*1024))
      return toast.error("Choose up to four images totaling 8 MB or less for a Codex message.");
    for (const file of images) {
      const id = crypto.randomUUID();
      if (shared) {
        if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) { toast.error("Choose PNG, JPEG, GIF or WebP."); continue; }
        // Keep the selection in memory until the user sends the message.
        const reader = new FileReader();
        reader.onload = () => {
          const url = String(reader.result);
          setAttachments(list => list.map(a=>a.id===id ? {...a,url,path:url} : a));
        };
        reader.onerror = () => { setAttachments(list=>list.filter(a=>a.id!==id)); toast.error("Couldn’t read image"); };
        setAttachments(list=>[...list,{id,url:"",bytes:file.size,name:file.name || "Pasted image"}]);
        reader.readAsDataURL(file);
        continue;
      }
      setAttachments((a) => [...a, { id, url: URL.createObjectURL(file), name: file.name || "Pasted image" }]);
      fetch("/api/upload", {
        method: "POST",
        headers: { "content-type": file.type, "x-agent-deck": "1" },
        body: file,
      })
        .then((r) => r.json())
        .then((j) => {
          if (!j.ok) throw new Error(j.error);
          setAttachments((a) => a.map((x) => (x.id === id ? { ...x, path: j.path } : x)));
        })
        .catch((e) => {
          toast.error((e as Error).message || "Couldn't attach image");
          setAttachments((a) => a.filter((x) => x.id !== id));
        });
    }
  };

  const uploading = attachments.some((a) => !a.path);
  const canSend = shared ? s.live && !shared.busy && !shared.warning && !uploading && (!!draft.trim() || !!attachments.length) : (canMessage || (canResume && !resuming && !attachments.length)) && !sending && !uploading && (!!draft.trim() || attachments.length > 0);

  const send = async () => {
    if (!canSend || sendLock.current) return;
    if (shared) {
      pinned.current = true;
      return shared.send(attachments.length ? attachments.map(a => a.path!) : undefined,
        () => setAttachments(list=>list.filter(a=>!attachments.includes(a))));
    }
    sendLock.current = true;
    const text = draft;
    const atts = attachments;
    // Show the message right away; it's swapped for the real one once the agent logs it.
    const p: Pending = { id: crypto.randomUUID(), text, images: atts.map((a) => a.url), at: Date.now(), sending: true };
    setSending(true);
    pinned.current = true;
    setPending((current) => [...current, p]);
    const ok = canResume
      ? await run({ action: "resume", prompt: text })
      : await run({ action: "send", text, images: atts.map((a) => a.path) });
    if (ok && canResume) refocusApp();
    if (ok) {
      setPending((current) => current.map((message) => message.id === p.id ? { ...message, sending: false } : message));
      if (drafts.get(draftKey) === text) drafts.delete(draftKey);
      setDraft((current) => current === text ? "" : current);
      setAttachments((current) => current.filter((a) => !atts.includes(a)));
    } else {
      setPending((current) => current.filter((message) => message.id !== p.id));
    }
    sendLock.current = false;
    setSending(false);
  };

  return (
    <section
      className={cn("conversation relative flex w-full min-h-0 min-w-0 flex-col", shared ? "flex-1" : "border-l lg:w-[52%] lg:max-w-3xl lg:shrink-0")}
      onPointerDown={onRead}
      onKeyDownCapture={onRead}
      onWheel={onRead}
      onDragEnter={(e) => {
        if (!canMessage || !e.dataTransfer.types.includes("Files")) return;
        dragDepth.current++;
        setDragging(true);
      }}
      onDragLeave={() => {
        if (--dragDepth.current <= 0) {
          dragDepth.current = 0;
          setDragging(false);
        }
      }}
      onDragOver={(e) => {
        if (canMessage && e.dataTransfer.types.includes("Files")) e.preventDefault();
      }}
      onDrop={(e) => {
        e.preventDefault();
        dragDepth.current = 0;
        setDragging(false);
        if (canMessage) addFiles([...e.dataTransfer.files]);
      }}
    >
      <Dialog open={!!closeTarget} onOpenChange={(open) => { if (!open && !closing) setCloseTarget(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Close this session?</DialogTitle>
            <DialogDescription className="break-words">
              {shared ? "This removes the chat from Active sessions on both devices. Reopen it from All sessions." : closeTarget?.terminalId
                ? `This ends the agent and closes its Ghostty terminal “${closeTarget.terminalName || closeTarget.title}”.`
                : `This ends the agent in “${closeTarget?.title}”.`} Saved chat history stays available.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={closing} onClick={() => setCloseTarget(null)}>Cancel</Button>
            <Button variant="destructive" disabled={closing} onClick={async () => {
              if (!closeTarget) return;
              setClosing(true);
              if (shared) {
                try { await shared.closeSession(); }
                catch (error) { toast.error((error as Error).message); }
                finally { setClosing(false); setCloseTarget(null); }
                return;
              }
              const ok = await run({ action: "close", key: closeTarget.key, terminalId: closeTarget.terminalId, pid: closeTarget.pid }, "Session closed");
              setClosing(false);
              setCloseTarget(null);
              if (ok) onClose();
            }}>Close session</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {dragging && (
        <div className="pointer-events-none absolute inset-2 z-20 flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed border-primary/60 bg-background/90">
          <ImagePlus className="size-6 text-primary" strokeWidth={1.75} />
          <p className="text-sm">Drop images to attach</p>
        </div>
      )}
      <header className="app-drag @container/detail flex shrink-0 flex-wrap items-center gap-1 border-b px-3 py-2">
        <Button variant="ghost" size="icon-sm" className="app-no-drag text-muted-foreground" onClick={onClose} aria-label="Close" title="Back to sessions">
          <ArrowLeft className="size-4 lg:hidden" /><X className="hidden size-4 lg:block" />
        </Button>
        <div className="min-w-[5rem] flex-1 px-1">
          <h2 className="truncate text-sm font-semibold tracking-tight" title={s.title}>{s.title}</h2>
          <span className="block text-xs text-muted-foreground">{agent.label}</span>
        </div>
        {shared?.hostChoice}
        <div className="app-no-drag ml-auto flex max-w-full flex-wrap items-center justify-end gap-1">
          {shared?.delivery ?? (s.cwd && <ShipProject sessionKey={s.key} shared={remote} />)}
          <SessionGraph session={s} items={items} shared={remote} compact />
          {shared?.interrupt && <Button variant="ghost" size="sm" disabled={shared.busy} onClick={shared.interrupt}>
            <OctagonX className="size-4" /><span className="@max-[590px]/detail:sr-only">Interrupt</span>
          </Button>}
          {shared && !s.live && <Button size="sm" variant="ghost" disabled={shared.busy}
            onClick={() => shared.resume().catch(error=>toast.error(error.message))}><History/>Resume</Button>}
          {s.live && s.status !== "running" && (shared || !!s.pid) && (
            <Button variant="ghost" size="sm" onClick={() => setCloseTarget(s)} title="Close session" aria-label="Close session"><Archive className="@min-[590px]/detail:hidden"/><span className="@max-[590px]/detail:sr-only">Close session</span></Button>
          )}
          {s.live && s.status === "running" && s.terminalId && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => run({ action: "interrupt" }, "Sent Esc")}>
                  <OctagonX className="size-4" />
                  Interrupt
                </Button>
              </TooltipTrigger>
              <TooltipContent>Press Esc in that terminal</TooltipContent>
            </Tooltip>
          )}
          {canResume && !resuming && !sending && (
            <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={async () => {
                if (await run({ action: "resume" }, "Resuming…")) refocusApp();
              }}>
              <History className="size-4" />
              Resume
            </Button>
          )}
          {shared ? <>
            <Button variant="ghost" size="sm" className="text-muted-foreground" title="Run log" aria-label="Run log" onClick={shared.openTools}>
              <ScrollText className="size-4" />
            </Button>
            <GhosttyButton taskId={s.key}/>
          </> : s.live && (
            <Tooltip>
              <TooltipTrigger asChild>
                <span>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-muted-foreground"
                    disabled={!s.terminalId}
                    aria-label="Open terminal"
                    onClick={() => run({ action: "focus" })}
                  >
                    <SquareArrowOutUpRight className="size-4" />
                    <span className="@max-[640px]/detail:sr-only">Open terminal</span>
                  </Button>
                </span>
              </TooltipTrigger>
              <TooltipContent>{s.terminalId ? `Focus “${s.terminalName}” in Ghostty` : `Couldn't match ${s.tty} to a Ghostty tab`}</TooltipContent>
            </Tooltip>
          )}
        </div>
      </header>
      {shared?.checkoutStatus}

      {displayState(s, now) === "input" && s.approval && (
        <div role="status" className="shrink-0 border-b bg-chart-3/10 px-6 py-3 text-sm md:px-8">
          <strong>Approval requested in terminal</strong>
          <p className="max-h-24 overflow-y-auto wrap-anywhere">{s.approval}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {s.terminalId ? "Choose Open terminal to review and respond." : `Review and respond in ${s.tty || "the original terminal"}.`}
          </p>
        </div>
      )}

      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
        className="conversation-scroll min-h-0 flex-1 overflow-y-auto"
      >
        <div className="pt-5">
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill status={displayState(s, now)} />
            <span className="min-w-0 flex-1 text-xs text-muted-foreground">{DISPLAY[displayState(s, now)].hint}</span>
            {shared && s.sessionId && <Button size="sm" variant="ghost" title={s.sessionId}
              className="text-xs text-muted-foreground" aria-label="Copy session ID"
              onClick={copySession}>
              <Copy /><span>Session ID</span>
            </Button>}
            {shared ? <RenameSession title={s.title} save={shared.rename} /> : <RenameChat session={s} refresh={onChanged} />}
          </div>
          <details className="mt-1 text-muted-foreground">
            <summary className="w-fit max-w-full truncate py-1 text-xs hover:text-foreground">
              Session details{s.cwd && " · " + shortPath(s.cwd, home)}
            </summary>
            <dl className="mt-2 rounded-lg bg-muted p-3 text-foreground grid grid-cols-[5.5rem_minmax(0,1fr)] gap-y-0.5 text-[13px]">
              <Prop label="Session">{s.title}</Prop>
              <Prop label="Agent">
                <span className="flex min-w-0 flex-wrap items-center gap-2">
                  <AgentMark agent={s.agent} />
                  {agent.label}
                  {s.model && <span className="font-mono text-xs text-muted-foreground">{s.model}</span>}
                </span>
              </Prop>
              {s.cwd && (
                <Prop label="Folder">
                  <span className="truncate font-mono text-xs">{shortPath(s.cwd, home)}</span>
                </Prop>
              )}
              {!!s.startedAt && <Prop label="Started">
                <span className="font-mono text-xs text-muted-foreground">
                  {new Date(s.startedAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} ·{" "}
                  {now - s.updatedAt < 10000 ? "active now" : `last active ${ago(s.updatedAt, now)} ago`}
                </span>
              </Prop>}
              {s.context != null && <Prop label="Context">
                <span className="detail-context flex items-center gap-2 text-xs" title={shared ? "Space left for recent chat before older exchanges roll out of the next run" : undefined}>
                  <ContextMeter value={s.context} shared={remote}/>{s.context}% {shared ? "recent chat space left" : "left"}
                </span>
              </Prop>}
              {shared && <Prop label="Process"><span className="text-xs text-muted-foreground">{shared.localHost ? "Mac" : "Cloud"} worker · Fresh CLI</span></Prop>}
              {!shared && s.live && (
                <Prop label="Process">
                  <span className="font-mono text-xs text-muted-foreground">
                    pid {s.pid} · {s.tty}
                    {s.terminalName ? ` · ${s.terminalName}` : ""}
                  </span>
                </Prop>
              )}
              {s.sessionId && (
                <Prop label={shared ? "Task ID" : "Session ID"}>
                  <button
                    className="flex min-w-0 items-center gap-1.5 text-left font-mono text-xs break-all text-muted-foreground hover:text-foreground"
                    onClick={copySession}
                  >
                    {s.sessionId}
                    <Copy className="size-3" />
                  </button>
                </Prop>
              )}
            </dl>
          </details>
          {s.note && <p className="mt-4 rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">{s.note}</p>}
        </div>

        <div className="py-6">
          {!s.hasTranscript ? (
            <p className="py-10 text-center text-sm text-muted-foreground">No transcript to show yet.</p>
          ) : items === null ? (
            <div className="space-y-3">
              <Skeleton className="ml-auto h-10 w-2/3" />
              <Skeleton className="h-20 w-full" />
              <Skeleton className="h-6 w-1/2" />
            </div>
          ) : items.length === 0 && !pending.length ? (
            <p className="py-10 text-center text-sm text-muted-foreground">No transcript to show yet.</p>
          ) : (
            <Transcript session={s} items={items} pending={pending} shared={remote} />
          )}
          {(!s.hasTranscript || items === null) && pending.length > 0 && (
            <div className="mt-4 space-y-4">
              {pending.map((p) => (
                <PendingBubble key={p.id} p={p} hasTranscript={s.hasTranscript} />
              ))}
            </div>
          )}
        </div>
      </div>

      {(s.live || canResume) && (
        <div className="composer-dock">
          {!attachments.length && shared?.parallel}
          {shared?.warning && <p role="status" className="mb-2 text-xs text-muted-foreground">{shared.warning}</p>}
          {!shared && s.live && !s.terminalId && <LinkTerminal session={s} onLinked={onChanged} />}
          <div className="message-composer @container/composer">
            {attachments.length > 0 && (
              <div className="flex flex-wrap gap-2 px-3 pt-3">
                {attachments.map((a) => (
                  <div key={a.id} className="group relative size-14 overflow-hidden rounded-md border bg-muted">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={a.url || undefined} alt={a.name} className={cn("size-full object-cover", !a.path && "opacity-50")} />
                    {!a.path && <Loader2 className="absolute inset-0 m-auto size-4 animate-spin text-muted-foreground" />}
                    <button
                      type="button"
                      onClick={() => setAttachments((x) => x.filter((y) => y.id !== a.id))}
                      className="absolute top-0.5 right-0.5 flex size-6 items-center justify-center rounded-md bg-background/90 shadow-xs hover:bg-background"
                      aria-label="Remove image"
                    >
                      <X className="size-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
            <PromptInput shared={remote} agent={s.agent} sessionKey={s.key}
              value={draft}
              onChange={(e) => {
                const value = e.target.value;
                if (shared) return shared.changeDraft(value);
                if (value) drafts.set(draftKey, value);
                else drafts.delete(draftKey);
                setDraft(value);
              }}
              onPaste={(e) => {
                if (shared && !canMessage) return;
                const files = [...e.clipboardData.files].filter((f) => f.type.startsWith("image/"));
                if (files.length) {
                  if (!e.clipboardData.getData("text/plain")) e.preventDefault();
                  addFiles(files);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  send();
                }
              }}
              aria-label={`Message ${agent.label}`}
              readOnly={shared?.busy ?? sending}
              placeholder={`Message ${agent.label}…`}
              className="max-h-40 min-h-[52px] resize-none border-0 bg-transparent shadow-none focus-visible:ring-0 dark:bg-transparent"
            />
            <div className="flex items-center gap-1 px-2 pb-2">
              {shared?.edits && <label className="flex shrink-0 items-center gap-1 py-1 text-xs text-muted-foreground">
                <input type="checkbox" disabled={shared.busy} checked={shared.edits.enabled}
                  onChange={e => shared.edits?.toggle(e.target.checked)} />Allow edits
              </label>}
              <input
                ref={fileInput}
                type="file"
                accept="image/png,image/jpeg,image/gif,image/webp"
                multiple
                hidden
                onChange={(e) => {
                  addFiles([...(e.target.files ?? [])]);
                  e.target.value = "";
                }}
              />
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="text-muted-foreground"
                    disabled={!canMessage}
                    onClick={() => fileInput.current?.click()}
                    aria-label="Attach images"
                  >
                    <ImagePlus className="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{shared && s.agent !== "codex" ? "Switch to Codex to attach images" : "Attach images, drag them in or paste"}</TooltipContent>
              </Tooltip>
              <span className={cn("text-xs text-muted-foreground", shared && "ml-2 hidden @min-[500px]/composer:inline")}>
                {resuming ? "Resuming conversation…" : canResume ? "Enter to resume and send" :
                  !shared && !canMessage ? "Link the tab above to send" : <span className="hidden @min-[360px]/composer:inline">Enter to send · Shift + Enter for a new line</span>}
              </span>
              <Button size="icon-sm" className="ml-auto" disabled={!canSend} onClick={send} aria-label="Send">
                <ArrowUp className="size-4" />
              </Button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

/** User turn; leading "[image]" lines from the transcript become small attachment chips. */
function UserBubble({ text }: { text: string }) {
  const lines = text.split("\n");
  const images = lines.filter((l) => l === "[image]").length;
  const body = lines.filter((l) => l !== "[image]").join("\n").trim();
  return (
    <div className="user-message max-w-[85%] space-y-1.5 px-3.5 py-2.5 text-sm leading-relaxed">
      {images > 0 && (
        <div className="flex flex-wrap gap-1">
          {Array.from({ length: images }).map((_, i) => (
            <span key={i} className="inline-flex h-5 items-center gap-1 rounded-sm border bg-background px-1.5 text-xs text-muted-foreground">
              <ImageIcon className="size-3" />
              Image {images > 1 ? i + 1 : ""}
            </span>
          ))}
        </div>
      )}
      {body && <p className="whitespace-pre-wrap break-words"><PromptText text={body} /></p>}
    </div>
  );
}

type Term = { id: string; name: string; cwd: string; usedBy: string | null };

/** Shown when we can't tell which Ghostty tab a session lives in: let the user pick it once. */
function LinkTerminal({ session: s, onLinked }: { session: ClientSession; onLinked: () => void }) {
  const [terms, setTerms] = React.useState<Term[] | null>(null);
  const [busy, setBusy] = React.useState(false);
  const load = React.useCallback(() => {
    fetch("/api/terminals")
      .then((r) => r.json())
      .then((j) => setTerms(j.terminals ?? []))
      .catch(() => setTerms([]));
  }, []);
  React.useEffect(load, [load]);
  // Free tabs in the session's folder first, then other free tabs; claimed ones last.
  const sorted = [...(terms ?? [])].sort(
    (a, b) => Number(!!a.usedBy) - Number(!!b.usedBy) || Number(b.cwd === s.cwd) - Number(a.cwd === s.cwd),
  );
  const link = async (terminalId: string) => {
    setBusy(true);
    try {
      await act({ action: "link", key: s.key, terminalId });
      toast("Linked — you can message it now");
      onLinked();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mb-2 flex items-center gap-2 rounded-md bg-muted px-3 py-2">
      <Link2 className="size-4 shrink-0 text-muted-foreground" />
      <p className="min-w-0 flex-1 text-xs text-muted-foreground">
        Which Ghostty tab is this session in? <span className="font-mono">{s.tty}</span>
      </p>
      <Select onValueChange={link} onOpenChange={(o) => o && load()} disabled={busy}>
        <SelectTrigger size="sm" className="h-7 w-56 bg-background text-xs">
          <SelectValue placeholder="Choose tab…" />
        </SelectTrigger>
        <SelectContent align="end">
          {sorted.length === 0 && <div className="px-2 py-1.5 text-xs text-muted-foreground">No Ghostty tabs found</div>}
          {sorted.map((t) => (
            <SelectItem key={t.id} value={t.id} className="text-xs">
              <span className="truncate">{t.name || t.cwd}</span>
              {t.usedBy ? (
                <span className="ml-1 text-muted-foreground">· {t.usedBy}</span>
              ) : t.cwd === s.cwd ? (
                <span className="ml-1 text-muted-foreground">· same folder</span>
              ) : null}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function PendingBubble({ p, hasTranscript }: { p: Pending; hasTranscript: boolean }) {
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="user-message max-w-[85%] space-y-2 px-3.5 py-2.5 text-sm leading-relaxed opacity-80">
        {p.images.length > 0 && (
          <div className="flex flex-wrap justify-end gap-1.5">
            {p.images.map((u) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img key={u} src={u} alt="" className="max-h-32 rounded-md border object-cover" />
            ))}
          </div>
        )}
        {p.text && <p className="whitespace-pre-wrap break-words"><PromptText text={p.text} /></p>}
      </div>
      <span className="text-[11px] text-muted-foreground">{p.sending ? "Sending…" : hasTranscript ? "Sent to Ghostty · awaiting transcript" : "Sent to Ghostty"}</span>
    </div>
  );
}

function Prop({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="flex h-7 items-center text-muted-foreground">{label}</dt>
      <dd className="flex min-h-7 min-w-0 items-center wrap-anywhere">{children}</dd>
    </>
  );
}

/** Group each tool call with its result so the chat reads as conversation, not a log. */
function Transcript({ items, session, pending, shared }: { shared?: boolean; items: ChatItem[]; session: ClientSession; pending: Pending[] }) {
  const blocks: ({ type: "pending"; message: Pending } | { type: "msg"; item: ChatItem } | { type: "tools"; calls: { call: ChatItem; result?: ChatItem }[] })[] = [];
  const byId = new Map<string, { call: ChatItem; result?: ChatItem }>();
  let nextPending = 0;
  for (const it of items) {
    while (nextPending < pending.length && it.ts != null && pending[nextPending].at <= it.ts) {
      blocks.push({ type: "pending", message: pending[nextPending++] });
    }
    const last = blocks[blocks.length - 1];
    if (it.kind === "tool") {
      const entry = { call: it };
      if (it.callId) byId.set(it.callId, entry);
      if (last?.type === "tools" && it.name !== "Skill" && last.calls[0].call.name !== "Skill") last.calls.push(entry);
      else blocks.push({ type: "tools", calls: [entry] });
    } else if (it.kind === "result") {
      const open = it.callId ? byId.get(it.callId) : last?.type === "tools" && last.calls.find(c => !c.result);
      if (open) open.result = it;
    } else blocks.push({ type: "msg", item: it });
  }
  for (const message of pending.slice(nextPending)) blocks.push({ type: "pending", message });
  return (
    <div className="space-y-6">
      {blocks.map((b, i) =>
        b.type === "pending" ? <PendingBubble key={b.message.id} p={b.message} hasTranscript={session.hasTranscript} /> : b.type === "msg" ? (
          b.item.kind === "user" ? (
            <div key={i} className="flex flex-col items-end gap-1">
              <UserBubble text={b.item.text} />
              <SessionGraph session={session} items={items} prompt={b.item} shared={shared} />
            </div>
          ) : (
            <Markdown key={i} text={b.item.text} sessionKey={shared ? undefined : session.key} />
          )
        ) : (
          <ToolGroup key={i} calls={b.calls} />
        ),
      )}
    </div>
  );
}

function ToolGroup({ calls }: { calls: { call: ChatItem; result?: ChatItem }[] }) {
  const [open, setOpen] = React.useState(false);
  const skill = calls[0].call;
  if (skill.name === "Skill") {
    return (
      <div className="flex items-center gap-1.5 px-1.5 text-xs text-muted-foreground">
        <Sparkles className="size-3.5 shrink-0 text-blue-500" />
        {calls[0].result?.toolError ? "Skill failed" : "Invoked skill"}
        <span className="truncate rounded bg-blue-500/10 px-1.5 py-0.5 font-medium text-blue-700 dark:text-blue-300">{skill.text}</span>
      </div>
    );
  }
  // MCP tools are named "mcp__server__tool"; the last part is the readable bit.
  const names = [...new Set(calls.map((c) => (c.call.name ?? "").split("__").pop()))].slice(0, 4).join(", ");
  return (
    <div className="text-sm">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex max-w-full items-center gap-1.5 whitespace-nowrap rounded-md px-1.5 py-0.5 text-xs text-muted-foreground transition-colors duration-150 hover:bg-accent"
      >
        <ChevronRight className={cn("size-3.5 shrink-0 transition-transform duration-150", open && "rotate-90")} />
        <Wrench className="size-3.5 shrink-0" />
        {calls.length} tool {calls.length === 1 ? "call" : "calls"}
        <span className="min-w-0 truncate font-mono">· {names}</span>
      </button>
      {open && (
        <div className="mt-1 space-y-2 border-l pl-3 ml-2.5">
          {calls.map((c, i) => (
            <div key={i} className="space-y-1">
              <p className="flex items-center gap-1.5 text-xs">
                <Hash className="size-3 text-muted-foreground" />
                <span className="font-mono">{c.call.name}</span>
              </p>
              {c.call.text && (
                <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted px-2 py-1.5 font-mono text-[11px] text-foreground">
                  {c.call.text}
                </pre>
              )}
              {c.result?.text && (
                <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md border px-2 py-1.5 font-mono text-[11px] text-muted-foreground">
                  {c.result.text}
                </pre>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Markdown({ text, sessionKey }: { text: string; sessionKey?: string }) {
  const preview = (target: string, children: React.ReactNode) => (
    <button type="button" title={target} className="cursor-pointer text-left text-primary underline underline-offset-2"
      onClick={() => act({ action: "preview-file", key: sessionKey, target }).catch((e) => toast.error(e.message))}>
      {children}
    </button>
  );
  return (
    <div className="prose-chat text-sm leading-relaxed">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, transcriptPaths]}
        urlTransform={(url, key) => key === "href" && /^file:\/\/\//i.test(url) ? url : defaultUrlTransform(url)}
        components={{
          a: ({ href, children }) =>
            href && /^https?:\/\//i.test(href) ? (
              <a href={href} target="_blank" rel="noreferrer" className="text-primary underline-offset-2 hover:underline">
                {children}
              </a>
            ) : href && !href.startsWith("#") && (!/^[a-z][\w+.-]*:/i.test(href) || /^file:\/\/\//i.test(href))
              && sessionKey ? preview(href, children) : <span>{children}</span>,
          ...(!sessionKey && {img: () => null}),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
