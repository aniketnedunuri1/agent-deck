"use client";

import * as React from "react";
import { toast } from "sonner";
import { Folder } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { AgentMark } from "@/components/deck";
import { act, desktop, refocusApp, shortPath } from "@/lib/client";
import { AGENTS, type AgentId } from "@/lib/types";
import { cn } from "@/lib/utils";

const TAKES_PROMPT: AgentId[] = ["claude", "codex", "gemini"];

export function NewSessionDialog({
  open,
  onOpenChange,
  installed,
  recentDirs,
  home,
  defaultAgent,
  onLaunched,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  installed: AgentId[];
  recentDirs: string[];
  home: string;
  defaultAgent?: AgentId;
  onLaunched: (launchId: string) => void;
}) {
  // Remounted on each open (keyed by the parent), so these initialisers act as "reset on open".
  const [agent, setAgent] = React.useState<AgentId>(() =>
    defaultAgent && installed.includes(defaultAgent) ? defaultAgent : installed[0] ?? "claude",
  );
  const [cwd, setCwd] = React.useState(() => (recentDirs[0] ? shortPath(recentDirs[0], home) : ""));
  const [prompt, setPrompt] = React.useState("");
  const [where, setWhere] = React.useState<"window" | "tab">("tab");
  const [busy, setBusy] = React.useState(false);

  const [picking, setPicking] = React.useState(false);
  const browse = async () => {
    setPicking(true);
    try {
      const start = cwd.trim() || "~";
      // In the desktop app use the native sheet; in a browser, the server shows macOS's picker.
      const d = desktop();
      const picked = d
        ? await d.pickFolder(start.replace(/^~(?=$|\/)/, home))
        : (await act({ action: "pick-folder", start })).path;
      if (picked) setCwd(shortPath(picked.replace(/\/$/, "") || "/", home));
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setPicking(false);
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await act({ action: "launch", agent, cwd, prompt: TAKES_PROMPT.includes(agent) ? prompt : "", where });
      toast(`Starting ${AGENTS.find((a) => a.id === agent)!.label}…`, { description: "It'll open here once it's up" });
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
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle className="text-base font-medium">New session</DialogTitle>
            <DialogDescription>Opens a Ghostty {where} in the folder and starts the agent.</DialogDescription>
          </DialogHeader>

          <div className="grid gap-1.5">
            <Label className="text-xs text-muted-foreground">Agent</Label>
            <div className="grid grid-cols-3 gap-1.5">
              {AGENTS.filter((a) => installed.includes(a.id)).map((a) => (
                <button
                  type="button"
                  key={a.id}
                  onClick={() => setAgent(a.id)}
                  className={cn(
                    "flex h-9 items-center gap-2 rounded-md border px-2.5 text-sm transition-colors duration-150 hover:bg-accent",
                    agent === a.id && "border-primary bg-accent",
                  )}
                >
                  <AgentMark agent={a.id} />
                  {a.label}
                </button>
              ))}
            </div>
            {installed.length === 0 && <p className="text-xs text-muted-foreground">Looking for installed agent CLIs…</p>}
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="cwd" className="text-xs text-muted-foreground">Folder</Label>
            <div className="flex gap-1.5">
              <div className="relative flex-1">
                <button
                  type="button"
                  onClick={browse}
                  aria-label="Choose folder"
                  className="absolute top-1/2 left-1 flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground"
                >
                  <Folder className="size-4" />
                </button>
                <Input id="cwd" value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="~/Documents/project" className="h-9 pl-9 font-mono text-xs" />
              </div>
              <Button type="button" variant="outline" className="h-9" onClick={browse} disabled={picking}>
                Browse…
              </Button>
            </div>
            {recentDirs.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {recentDirs.slice(0, 8).map((d) => (
                  <button
                    type="button"
                    key={d}
                    onClick={() => setCwd(shortPath(d, home))}
                    className="h-6 rounded-sm bg-muted px-1.5 font-mono text-[11px] text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground"
                  >
                    {d.split("/").pop() || d}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="prompt" className="text-xs text-muted-foreground">
              First message <span className="text-muted-foreground/70">(optional)</span>
            </Label>
            <Textarea
              id="prompt"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              disabled={!TAKES_PROMPT.includes(agent)}
              placeholder={TAKES_PROMPT.includes(agent) ? "What should it work on?" : "This agent starts without a first message"}
              className="min-h-20"
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) (e.currentTarget.form as HTMLFormElement)?.requestSubmit();
              }}
            />
          </div>

          <DialogFooter className="items-center sm:justify-between">
            <Select value={where} onValueChange={(v) => setWhere(v as "window" | "tab")}>
              <SelectTrigger size="sm" className="h-8 w-40 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="tab">New tab in Ghostty</SelectItem>
                <SelectItem value="window">New Ghostty window</SelectItem>
              </SelectContent>
            </Select>
            <div className="flex gap-2">
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button type="submit" disabled={busy || !installed.includes(agent)}>
                Start session <kbd className="border-primary-foreground/30 bg-transparent text-primary-foreground/80">⌘⏎</kbd>
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
