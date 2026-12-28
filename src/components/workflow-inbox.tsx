"use client";

import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Inbox } from "lucide-react";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";

type Suggestion = { id: string; token: string; skill: string; title: string; rule: string; sessions: number; days: number; projects: number; evidence: string; benefit: string };
type Report = { installed?: boolean; scanned: number | null; partial: boolean; items: Suggestion[] };

export function WorkflowInbox({lazy = false}: {lazy?: boolean}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<Report>();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const sequence = useRef(0);
  const items = report?.items ?? [];

  useEffect(() => {
    if (lazy && !open) return;
    let disposed = false;
    async function read() {
      const seq = ++sequence.current;
      try {
        const r = await fetch("/api/workflow", { cache: "no-store" });
        if (!r.ok) throw Error();
        const data = await r.json();
        if (!disposed && seq === sequence.current) {
          setReport(data);
          setError("");
        }
      } catch {
        if (!disposed && seq === sequence.current) setError("Can’t read the local workflow report. Check the workflow-review skill.");
      }
    }
    void read();
    const timer = open ? undefined : window.setInterval(read, 30 * 60 * 1000);
    if (!open) window.addEventListener("focus", read);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", read);
    };
  }, [open,lazy]);

  async function decide(item: Suggestion, action: "approve" | "dismiss") {
    if (!item || busy) return;
    ++sequence.current;
    setBusy(true);
    try {
      const r = await fetch("/api/workflow", {
        method: "POST", headers: { "Content-Type": "application/json", "x-agent-deck": "1" },
        body: JSON.stringify({ action, id: item.id, token: item.token }),
      });
      if (!r.ok) throw Error();
      setReport(await r.json());
      setMessage(action === "approve" ? "Updated /" + item.skill + " for future sessions." : "Dismissed. You won’t see this suggestion again.");
    } catch {
      setError("Couldn’t confirm the change. Reopen the inbox to refresh.");
    } finally {
      setBusy(false);
    }
  }

  if (!lazy && report?.installed === false) return null;

  return <>
    <button className="flex h-10 w-full items-center gap-3 rounded-xl px-3 text-sm hover:bg-sidebar-accent"
      onClick={() => { setMessage(""); setOpen(true); }}>
      <Inbox className="size-4"/> Workflow inbox
      {items.length > 0 && !error && <span className="ml-auto rounded-full bg-primary px-2 text-xs text-primary-foreground">{items.length}</span>}
    </button>
    <Dialog open={open} onOpenChange={value => { if (!busy) setOpen(value); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>Workflow inbox</DialogTitle>
          <DialogDescription>Recurring problems across projects. Review each change before it applies to Codex, Claude and Cursor.</DialogDescription>
        </DialogHeader>
        {message && <p role="status" className="text-sm">{message}</p>}
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> :
          !report ? <p>Checking…</p> : items.length ? items.map(item => (
            <article key={item.id} className="space-y-3 border-t pt-4">
              <h3 className="font-semibold">{item.title}</h3>
              <p className="text-sm">{item.evidence}</p>
              <p className="text-xs text-muted-foreground">{item.projects} projects · {item.sessions} sessions · {item.days} days in the last month</p>
              <div className="rounded-xl border bg-muted/40 p-4 text-sm">
                <p className="mb-2 font-medium">Add to shared /{item.skill}</p>
                <p>{item.rule}</p>
              </div>
              <p className="text-sm text-muted-foreground">{item.benefit}</p>
              <div className="flex justify-end gap-2">
                <Button variant="outline" disabled={busy} onClick={() => decide(item, "dismiss")}>Dismiss permanently</Button>
                <Button disabled={busy} onClick={() => decide(item, "approve")}>Approve and apply</Button>
              </div>
            </article>
          )) :
          <div className="flex items-center gap-3 rounded-xl border p-4 text-sm">
            <CheckCircle2 className="size-5 shrink-0 text-muted-foreground"/>
            {report.scanned ? "Nothing waiting for review." : "Waiting for the first local scan."}
          </div>}
        {report?.scanned && <p className="text-xs text-muted-foreground">
          Last scan {new Date(report.scanned * 1000).toLocaleString()}{report.partial && " · Some history unavailable"}
        </p>}
      </DialogContent>
    </Dialog>
  </>;
}
