import { deckFetch } from "@/lib/client";
import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, CircleAlert, GitBranch, GitPullRequest, RefreshCw } from "lucide-react";
import type { Task } from "@/lib/residents";
import { cn } from "@/lib/utils";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "./ui/dialog";

type Location = {
  path: string; repo: string | null; branch: string | null; checkoutBranch: string | null;
  base: string; source: string; ahead: number; behind: number;
  taskBranch: string | null; kind: "checkout" | "managed" | "detached";
  pull?: { number: number | null; head: string | null; checkedAt: number };
};

function comparison(git: Location) {
  if (git.behind && git.ahead) return "Diverged";
  if (git.behind) return git.behind + " behind";
  if (git.ahead) return git.ahead + " ahead";
  if (git.pull?.head && git.pull.head !== git.source) return "PR differs";
  if (git.checkoutBranch !== git.branch) return "Branch switched";
  if (git.pull?.head && Date.now() - git.pull.checkedAt < 15 * 60_000) return "Up to date";
  return git.kind === "checkout" ? "Local HEAD" : "Matches local";
}

function Field({ label, value }: { label: string; value: string }) {
  return <div className="min-w-0">
    <dt className="text-xs text-muted-foreground">{label}</dt>
    <dd className="mt-0.5 font-mono text-xs select-text wrap-anywhere">{value}</dd>
  </div>;
}

export function TaskLocation({ task, project, write }: { task: Task; project: string; write: boolean }) {
  const { thread, id: taskId } = task;
  const [git, setGit] = useState<Location | null>();
  const [busy, setBusy] = useState(false);
  const [error, report] = useState("");
  const checking = useRef(false);
  const version = useRef(0);
  // Local Git only. Keep this out of the chat poll and off hidden tabs.
  useEffect(() => {
    const controller = new AbortController();
    let last = 0;
    async function read() {
      if (checking.current || document.hidden || Date.now() - last < 5000) return;
      last = Date.now();
      const id = ++version.current;
      const params = new URLSearchParams({ view: "location", thread, project, taskId });
      try {
        const response = await deckFetch("/api/residents?" + params, {
          cache: "no-store", signal: controller.signal, headers: { "x-agent-deck": "1" },
        });
        const result = response.ok ? await response.json() : null;
        if (!controller.signal.aborted && id === version.current) setGit(result);
      } catch {
        if (!controller.signal.aborted && id === version.current) setGit(null);
      }
    }
    void read();
    const timer = setInterval(read, 60000);
    window.addEventListener("focus", read);
    document.addEventListener("visibilitychange", read);
    return () => {
      controller.abort();
      clearInterval(timer);
      window.removeEventListener("focus", read);
      document.removeEventListener("visibilitychange", read);
    };
  }, [thread, project, taskId]);

  async function refresh() {
    if (!git?.repo || !git.branch || checking.current) return;
    version.current++;
    checking.current = true;
    setBusy(true);
    report("");
    try {
      const res = await deckFetch("/api/residents", {
        method: "POST", headers: { "x-agent-deck": "1", "content-type": "application/json" },
        body: JSON.stringify({ action: "checkPull", thread, project, taskId, repo: git.repo, branch: git.branch }),
      });
      const result = await res.json();
      if (!res.ok) throw Error(result.error);
      setGit(result);
    } catch (e) {
      report(e instanceof Error ? e.message : "GitHub check failed.");
    } finally {
      checking.current = false;
      setBusy(false);
    }
  }

  if (task.native?.direct) return <span className="px-2 text-xs">Editing project directly</span>;
  if (!git) return task.worktree ? <span role="status" className="truncate px-2 text-xs text-muted-foreground">
    {git === undefined ? "Checking worktree…" : "Worktree unavailable"}
  </span> : null;
  const name = git.repo?.split("/").pop();
  const branch = git.branch ?? "Detached HEAD";
  const delivery = task.worktree?.delivery;
  const taskPR = delivery?.number && delivery.repo === git.repo ? delivery.number : null;
  const number = git.pull?.number ?? taskPR;
  const differs = git.pull?.head && git.pull.head !== git.source;
  const warning = git.behind || git.ahead || differs || git.checkoutBranch !== git.branch;
  const label = comparison(git);
  const info = git.kind === "checkout" ? write
    ? "The first write creates a separate worktree from this commit. Uncommitted checkout changes stay in place."
    : "Read-only tasks use the selected checkout. If the project has a tracked Codex config, they read a temporary copy of this commit without local edits or project settings."
    : git.kind === "managed" ? "This task edits its own branch in a separate worktree."
      : "This task uses a detached worktree. Start a new task on a local branch for a managed worktree.";
  return <Dialog>
    <DialogTrigger asChild>
      <button type="button" aria-label="Workspace details" title={"Source " + branch + " · " + git.path + " · " + git.base.slice(0, 8) + " · " + label}
        className="order-last flex h-7 min-w-0 basis-full cursor-pointer items-center gap-2 rounded-md px-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none @3xl:order-none @3xl:flex-1 @3xl:px-2">
        <GitBranch className="size-3.5 shrink-0" />
        <span className="truncate text-foreground"><span className="hidden text-muted-foreground @4xl:inline">Source </span>{branch}</span>
        {number && <span className="flex shrink-0 items-center gap-1"><GitPullRequest className="size-3" />{git.pull?.number ? "PR" : "Task PR"} #{number}</span>}
        <span className={cn("ml-auto flex shrink-0 items-center gap-1", warning ? "text-amber-700 dark:text-amber-400"
          : label === "Up to date" && "text-emerald-700 dark:text-emerald-400")}>
          {warning ? <CircleAlert className="size-3.5" /> : <Check className="size-3.5" />}{label}
        </span>
        <ChevronDown className="size-3 shrink-0" />
      </button>
    </DialogTrigger>
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
      <DialogHeader className="min-w-0 pr-5 text-left">
        <DialogTitle className="wrap-anywhere">{name || "Workspace"} · {label}</DialogTitle>
        <DialogDescription>{info}</DialogDescription>
      </DialogHeader>
      <dl className="grid min-w-0 gap-3">
        {git.kind !== "checkout" && <>
          <Field label="Task folder" value={git.path} />
          <Field label="Task branch and commit" value={(git.taskBranch || "Detached HEAD") + " · " + git.base} />
        </>}
        <Field label="Source project" value={project} />
        <Field label="Local source branch and commit" value={branch + " · " + git.source} />
        {git.checkoutBranch !== git.branch && <Field label="Checkout now on" value={git.checkoutBranch || "Detached HEAD"} />}
      </dl>
      {git.kind !== "checkout" && <p className="text-xs text-muted-foreground">
        {git.behind || git.ahead ? "Task vs. local source · " + git.behind + " behind · " + git.ahead + " ahead. "
          : "Task and local source commits match. "}This compares commits only. Uncommitted edits appear under Changes.
      </p>}
      {git.repo && <div className="min-w-0 space-y-2 border-t pt-3 text-xs wrap-anywhere">
        <p className="font-medium">{git.repo}</p>
        {taskPR && <a className="block underline" href={"https://github.com/" + git.repo + "/pull/" + taskPR} target="_blank" rel="noreferrer">Task PR #{taskPR}</a>}
        {git.pull ? <>
          {git.pull.number ? <a className="block underline" href={"https://github.com/" + git.repo + "/pull/" + git.pull.number} target="_blank" rel="noreferrer">
            Source PR #{git.pull.number} · {git.pull.head?.slice(0, 8)}</a> : <p>No open PR found for {branch}.</p>}
          <p className="text-muted-foreground">Last checked {new Date(git.pull.checkedAt).toLocaleString()}
            {git.pull.head && (differs ? " · PR head differs from local source" : " · PR head matched local source")}</p>
        </> : <p className="text-muted-foreground">Source PR hasn’t been checked.</p>}
        {error && <p role="alert" className="text-destructive">{error}</p>}
        {git.branch && <Button size="sm" variant="outline" onClick={refresh} disabled={busy}>
          <RefreshCw className={busy ? "animate-spin" : ""} />{busy ? "Checking GitHub…" : "Check GitHub"}
        </Button>}
      </div>}
    </DialogContent>
  </Dialog>;
}
