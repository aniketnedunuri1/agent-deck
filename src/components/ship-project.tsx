"use client";

import { desktop } from "@/lib/client";
import { useState } from "react";
import { GitMerge, GitPullRequest, Loader2, ExternalLink } from "lucide-react";
import type { ShipPreview } from "@/lib/server/ship";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "./ui/dialog";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";

export function ShipProject({ sessionKey, shared }: { sessionKey: string; shared?: boolean }) {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<ShipPreview>();
  const [busy, setBusy] = useState<"preview" | "ship">();
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ url: string; merged?: boolean; message: string }>();

  async function request(action: "preview" | "ship") {
    setBusy(action);
    setError("");
    setResult(undefined);
    if (action === "preview") setPreview(undefined);
    try {
      const response = await fetch("/api/ship", {
        method: "POST",
        headers: { "content-type": "application/json", "x-agent-deck": "1" },
        body: JSON.stringify({
          key: sessionKey,
          action,
          token: preview?.token,
          title: preview?.title,
          description: preview?.description,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw Error(data.error || "Couldn’t reach GitHub.");
      if (data.preview) setPreview(data.preview);
      else setResult(data);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (busy === "ship") return;
        setOpen(value);
        if (value && !shared) void request("preview");
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm" variant="outline" title="Ship to main" aria-label="Ship to main">
          <GitMerge className="size-4" />
          <span className="max-sm:sr-only">Ship to main</span>
        </Button>
      </DialogTrigger>
      {shared ? <DialogContent>
        <DialogHeader>
          <DialogTitle>Ship to main</DialogTitle>
          <DialogDescription>
            Shipping requires a local Git checkout with verified edits from a Mac session. Cloud chats have no local edit log. Opening Mac tools keeps this conversation in the cloud.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" onClick={()=>setOpen(false)}>Close</Button>
          {desktop()?.openLocal && <Button onClick={()=>{setOpen(false); void desktop()?.openLocal?.();}}>Open Mac tools</Button>}
        </DialogFooter>
      </DialogContent> : <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg" showCloseButton={busy !== "ship"}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <GitPullRequest className="size-4" />
            {result ? (result.merged ? "Merged into main" : "Pull request open") : "Ship to main"}
          </DialogTitle>
          <DialogDescription>
            {result
              ? result.message
              : "Only files that match recorded edits in this chat are included. Shell edits, deletions and mixed changes are skipped. Review the list before merging."}
          </DialogDescription>
        </DialogHeader>
        {busy === "preview" && (
          <p role="status" className="flex gap-2">
            <Loader2 className="size-4 animate-spin" />
            Checking repository…
          </p>
        )}
        {preview && !result && (
          <>
            <div className="min-w-0 rounded-lg border">
              <div className="space-y-1 p-3">
                <div className="break-all font-semibold">{preview.repo}</div>
                <div className="break-all font-mono text-xs text-muted-foreground">{preview.root}</div>
                <div className="break-all font-mono text-xs">{preview.branch} → PR → main</div>
              </div>
              <pre className="max-h-36 overflow-auto border-t bg-muted/50 p-3 text-xs">
                {preview.files || "No verified changes from this chat."}
              </pre>
            </div>
            {preview.skipped > 0 && (
              <p role="status">Skipped {preview.skipped} files that could not be verified.</p>
            )}
            {preview.files && (
              <>
                <label className="grid gap-1.5 font-medium">
                  PR title
                  <Input
                    value={preview.title}
                    maxLength={150}
                    disabled={!!busy}
                    onChange={(e) => setPreview({ ...preview, title: e.target.value })}
                  />
                </label>
                <label className="grid gap-1.5 font-medium">
                  Description
                  <Textarea
                    className="max-h-32 font-normal"
                    value={preview.description}
                    maxLength={4000}
                    disabled={!!busy}
                    onChange={(e) => setPreview({ ...preview, description: e.target.value })}
                  />
                </label>
                <p className="text-xs text-muted-foreground">
                  Checks before publishing · {preview.checks.join(" · ")}
                </p>
              </>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="break-words text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          {busy !== "ship" && (
            <Button variant="outline" onClick={() => setOpen(false)}>
              {result || !preview?.files ? "Close" : "Cancel"}
            </Button>
          )}
          {result ? (
            <Button asChild>
              <a href={result.url} target="_blank" rel="noreferrer">
                View PR <ExternalLink />
              </a>
            </Button>
          ) : error ? (
            <Button onClick={() => request("preview")}>Refresh preview</Button>
          ) : (
            preview?.files && (
              <Button
                disabled={!!busy || !preview.title.trim() || !preview.description.trim()}
                onClick={() => request("ship")}
              >
                {busy ? (
                  <>
                    <Loader2 className="animate-spin" />
                    Checking and shipping…
                  </>
                ) : (
                  <>
                    <GitMerge />
                    Create PR &amp; merge
                  </>
                )}
              </Button>
            )
          )}
        </DialogFooter>
      </DialogContent>}
    </Dialog>
  );
}
