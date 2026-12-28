import { deckFetch } from "@/lib/client";
import { useEffect, useState } from "react";
import type { Action, PRPreview, Turn } from "@/lib/residents";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";

export type PRRequest = { project: string; number: number; operation: Extract<Action, { action: "send" }> };

export function PRReview({ request, cancel, submit }: {
  request: PRRequest; cancel: () => void; submit: (operation: PRRequest["operation"]) => void;
}) {
  const { operation, project } = request;
  const [target, show] = useState<PRPreview>();
  const [error, report] = useState("");
  const [input, change] = useState(request.number ? String(request.number) : "");
  const number = Number(input);
  useEffect(() => {
    const url = new URLSearchParams({ view: "pr-preview", project, thread: operation.thread, taskId: operation.taskId });
    const ctrl = new AbortController();
    deckFetch("/api/residents?" + url, { signal: ctrl.signal, cache: "no-store", headers: { "x-agent-deck": "1" } })
      .then(async res => {
        const body = await res.json();
        if (!res.ok) throw Error(body.error);
        show(body);
      }).catch(err => { if (!ctrl.signal.aborted) report(err.message); });
    return () => ctrl.abort();
  }, [operation, project]);

  return <Dialog open onOpenChange={open => { if (!open) cancel(); }}>
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>Update an existing pull request?</DialogTitle>
        <DialogDescription>
          Approve one run to edit and test in this task’s worktree, then commit and push the tested changes to the PR branch on GitHub.
          The PR stays open. This can trigger CI.
        </DialogDescription>
      </DialogHeader>
      <div className="grid min-w-0 gap-3 text-sm wrap-anywhere">
        <p className="max-h-28 overflow-auto rounded-lg bg-muted p-3 whitespace-pre-wrap">{operation.prompt}</p>
        {error ? <p role="alert" className="text-destructive">{error}</p> : target ? <>
          <p>{target.repo} · <strong>{target.branch}</strong> at <code>{target.base.slice(0, 8)}</code></p>
          <Label htmlFor="pr-number">Existing PR number</Label>
          <Input id="pr-number" maxLength={12} inputMode="numeric" value={input} readOnly={!!request.number} placeholder="PR number"
            onChange={e => change(e.target.value.replace(/\D/g, ""))} />
          {target.diff && <details>
            <summary className="cursor-pointer">Includes existing task changes</summary>
            <pre className="max-h-48 overflow-auto p-2 text-xs">{target.diff}</pre>
          </details>}
          <p className="text-xs text-muted-foreground">Approval expires in 30 minutes. If tests fail, files are deleted or the PR head changes, delivery stops. Retrying a message never repeats this approval.</p>
        </> : <p role="status">Checking local branch…</p>}
      </div>
      <DialogFooter>
        <Button variant="ghost" onClick={cancel}>Cancel</Button>
        <Button variant="outline" onClick={() => submit(operation)}>Run locally only</Button>
        <Button disabled={!target || !/^[1-9]\d*$/.test(input) || !Number.isSafeInteger(number)} onClick={() => {
          if (!target) return;
          const { repo, branch, base, tree } = target;
          submit({ ...operation, prApproval: { repo, branch, base, tree, number } });
        }}>Run &amp; update PR{input && " #" + input}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

export function PRResult({ turn }: { turn: Turn }) {
  const pr = turn.prUpdate;
  if (!pr) return null;
  const pending = turn.status === "queued" || turn.status === "running";
  const result = pr.head ? "Updated · " + pr.head.slice(0, 8)
    : pending ? "Update requested" : pr.issue || "Update skipped";
  return <p className="rounded-md border p-2 text-xs wrap-anywhere" role="status">
    <a href={"https://github.com/" + pr.repo + "/pull/" + pr.number} rel="noreferrer" target="_blank" className="font-medium underline">
      PR #{pr.number}</a> · {pr.branch} · {result}
  </p>;
}
