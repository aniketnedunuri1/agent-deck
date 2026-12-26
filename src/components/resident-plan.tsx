import { useState } from "react";
import { ListChecks } from "lucide-react";
import type { LeadPlan, Proposal, Save, Snapshot, Task } from "@/lib/residents";
import { routePrompt } from "../../scripts/resident-routing.mjs";
import { restricted } from "./resident-permissions";
import { providers } from "./resident-routing";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "./ui/dialog";
import { Textarea } from "./ui/textarea";

type Props = {
  task: Task; data: Snapshot; busy: boolean; save: Save;
  visit: (thread: string, id: string, project?: string, turnId?: string) => void;
};

function runtime({ route, effort }: Proposal["steps"][number] | LeadPlan["steps"][number]) {
  if (!route) return "No unique match in this project. Ask for a revised plan.";
  return [providers[route.provider], route.model || "CLI default", effort ? effort + " effort" : route.provider === "codex" && "Default effort",
    route.provider === "compatible" ? "Chat only · separately billed" : "Fresh CLI · read only"].filter(Boolean).join(" · ");
}

function order(after: number[]) {
  return after.length ? "After " + after.join(" + ") : "Independent";
}

export function PlanReview(props: Props) {
  const { task, data } = props;
  const plan = task.plan;
  const done = plan?.steps.filter(s => s.status === "completed").length;
  return <Dialog>
    <DialogTrigger asChild>
      <Button size="sm" variant="outline" aria-live="polite">
        <ListChecks />{plan ? "Plan · " + done + "/" + plan.budget + " · " + plan.state : "Review team plan"}
      </Button>
    </DialogTrigger>
    <DialogContent className="max-h-[92dvh] overflow-y-auto wrap-anywhere sm:max-w-xl">
      <DialogHeader className="min-w-0 pr-5 text-left">
        <DialogTitle>{plan ? "Team plan · " + plan.state : "Review team plan"}</DialogTitle>
        <DialogDescription>{data.project}</DialogDescription>
      </DialogHeader>
      {plan ? <Progress {...props} plan={plan} /> :
        task.proposal && <Review {...props} proposal={task.proposal} />}
    </DialogContent>
  </Dialog>;
}

function Review({ proposal, task, data, busy, save }: Props & { proposal: Proposal }) {
  // Keep the original recipients and route expectations while polling.
  const [initial] = useState(() => ({ proposal, task, request: crypto.randomUUID() }));
  const [briefs, edit] = useState(proposal.steps.map(s => s.brief));
  const stale = initial.task.latestTurnId !== task.latestTurnId || initial.task.control?.revision !== task.control?.revision ||
    JSON.stringify(proposal) !== JSON.stringify(initial.proposal);
  const active = data.delegations.filter(d => d.parentTaskId === task.id && ["queued", "running"].includes(d.status));
  const steps = initial.proposal.steps.map((s, i) => {
    const brief = briefs[i].trim();
    const decision = s.route && routePrompt({ ...s.route, permissions: restricted }, brief);
    const error = !s.route ? "Specialist unavailable" : !brief ? "Enter a brief" :
      active.some(d => d.childThread === s.route?.id) ? "Already assigned" :
      s.route.provider === "compatible" && data.settings.cliOnly ? "CLI only is enabled" :
      decision?.local ? "Use task status directly" : decision?.blocked;
    return { step: { ...s, brief, effort: decision?.effort }, error };
  });
  const warning = stale ? "Proposal changed. Close and review again." :
    active.length + steps.length > 3 ? "Wait for open assignments to finish." :
    data.turns.some(t => t.taskId === task.id && ["queued", "running"].includes(t.status)) ? "Wait for the lead to finish." : "";
  return <div className="grid min-w-0 gap-4">
    <p className="font-medium">{initial.proposal.goal}</p>
    <p className="text-xs text-muted-foreground">Each fresh task gets the edited brief, specialist instructions and standard read-only rules.
      Remove private details. Dependencies control timing only. No history, notes, checkpoint, MCP grants or other replies are shared.</p>
    {steps.some(({ step }) => step.route && step.route.provider !== "compatible") &&
      <p className="text-xs text-amber-700 dark:text-amber-400">
        Codex specialists have read-only commands scoped to this project.
        {steps.some(({ step }) => step.route?.provider === "claude") && " Claude CLI may read outside this project."}
        {data.agents.some(a => a.id === task.thread && a.name.toLowerCase() === "commando") &&
          " For code changes, use Draft Forge request and review the folder grant."}
      </p>}
    {steps.map(({ step, error }, i) => <section key={i} className="grid min-w-0 gap-2 border-t pt-3">
      <label htmlFor={"brief-" + i} className="font-medium">{i + 1}. {step.helper} · {order(step.after)}</label>
      <p className="text-xs text-muted-foreground">{runtime(step)}</p>
      {step.route?.instructions && <details className="text-xs">
        <summary className="cursor-pointer">Specialist instructions</summary>
        <p className="mt-2 whitespace-pre-wrap">{step.route.instructions}</p>
      </details>}
      <Textarea id={"brief-" + i} value={briefs[i]} maxLength={4000} readOnly={busy} className="max-h-56 min-h-24"
        onChange={e => edit(briefs.map((b, j) => i === j ? e.target.value : b))} />
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </section>)}
    <p className="text-xs text-muted-foreground">Approval starts one run per specialist. The lead’s planning turn is separate. No automatic retries or synthesis calls.
      One plan per task. Use Missions for changes.</p>
    {warning && <p role="alert" className="text-destructive">{warning}</p>}
    <Button disabled={busy || !!warning || steps.some(s => s.error)} onClick={() => {
      if (task.latestTurnId && data.project) void save({ action: "coordinate", decision: "approve",
        taskId: task.id, thread: task.thread, project: data.project, source: task.latestTurnId, request: initial.request,
        controlRevision: task.control?.revision, plan: { ...initial.proposal, steps: steps.map(s => s.step) } });
    }}>Approve {steps.length} {steps.length === 1 ? "run" : "runs"}</Button>
  </div>;
}

type Running = Props & { plan: LeadPlan };

function Progress(props: Running) {
  const { task, plan, visit, busy, save, data } = props;
  const active = ["active", "paused"].includes(plan.state);
  const paused = plan.state === "paused";
  const decide = (decision: "pause" | "resume" | "cancel") => {
    if (!data.project || (decision === "cancel" && !window.confirm("Stop all remaining steps? Used runs cannot be recovered."))) return;
    void save({ action: "coordinate", decision, taskId: task.id, thread: task.thread, project: data.project,
      source: plan.source, revision: plan.revision, controlRevision: task.control?.revision });
  };
  return <div className="grid min-w-0 gap-3">
    <p className="font-medium">{plan.goal}</p>
    <p className="text-xs text-muted-foreground">{plan.budget - plan.remaining} of {plan.budget} runs used · {plan.remaining} unspent · no retries</p>
    {active && <>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={busy} onClick={() => decide(paused ? "resume" : "pause")}>{paused ? "Resume" : "Pause"}</Button>
        <Button size="sm" disabled={busy} variant="outline" onClick={() => decide("cancel")}>Cancel plan</Button>
      </div>
      <p className="text-xs text-muted-foreground">Pause holds new starts. Running steps can finish.
        {task.control?.state !== "agent" && " Return control to the lead for dispatch."}</p>
    </>}
    {plan.steps.map((step, i) => {
      const helper = data.agents.find(a => a.id === step.route.id);
      const leadPaused = data.agents.find(a => a.id === task.thread)?.paused;
      const waiting = step.after.some(n => plan.steps[n - 1].status !== "completed");
      const status = step.status !== "queued" ? step.status : paused ? "paused" : leadPaused ? "lead paused" : waiting ? "waiting" :
        helper?.paused ? "helper paused" : helper?.providerLimitedUntil ? "quota hold" :
        helper && helper.dailyLimit !== null && helper.runsToday >= helper.dailyLimit ? "daily limit" : "queued";
      return <section key={step.turnId} className="grid min-w-0 gap-1.5 border-t pt-3">
        <h3 className="font-medium">{i + 1}. {step.helper} · {status}</h3>
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">{order(step.after)} · View brief</summary>
          <p className="my-2">{runtime(step)}</p>
          <p className="whitespace-pre-wrap">{step.brief}</p>
        </details>
        {!step.available ? <p>Project access changed.</p> : <>
          <p className="whitespace-pre-wrap text-xs">{step.error || step.excerpt || step.activity?.split("\n").at(-1)}</p>
          <Button size="sm" variant="link" className="justify-self-start px-0"
            onClick={() => step.taskId && visit(step.route.id, step.taskId, data.project ?? undefined, step.turnId)}>
            {step.status === "completed" ? "Open full reply" : "Open task"}
          </Button>
        </>}
      </section>;
    })}
    <details className="text-xs text-muted-foreground">
      <summary className="cursor-pointer">Decision history</summary>
      {plan.events.map((e, i) => <p key={i}>{new Date(e.at).toLocaleString()} · {e.decision}</p>)}
    </details>
    {plan.state === "incomplete" && <p>Inspect stopped or failed tasks before approving replacement work in a new task.</p>}
    {plan.state === "saved" && <p>Saved in checkpoint evidence.</p>}
    {["completed", "incomplete"].includes(plan.state) && plan.steps.some(s => s.excerpt) && <Consolidate {...props} />}
  </div>;
}

function Consolidate({ task, plan, busy, save, data }: Running) {
  const replies = plan.steps.filter(s => s.status === "completed");
  const [revision] = useState(task.revision);
  const [summary, edit] = useState(() => [
    plan.goal.slice(0, 180) + " · " + replies.length + "/" + plan.budget + " completed",
    ...replies.map(s => s.helper + " — " + (s.excerpt ?? "").slice(0, 320) + ((s.excerpt?.length ?? 0) > 320 ? "…" : "")),
  ].join("\n"));
  const sources = replies.map(s => s.route.name + " · " + s.turnId).join("\n");
  const length = [task.evidence, summary.trim(), sources].filter(Boolean).join("\n").length;
  return <div className="grid min-w-0 gap-2 border-t pt-3">
    <label htmlFor="summary" className="font-medium">Review checkpoint summary</label>
    <p className="text-xs text-muted-foreground">Edit these excerpts before sharing with the lead. Appends to evidence with reply links. No model call.</p>
    <Textarea id="summary" className="max-h-64 min-h-32" maxLength={2000} value={summary} readOnly={busy} onChange={e => edit(e.target.value)} />
    <p className="text-xs text-muted-foreground">{length} / 2,000 characters including existing evidence and links</p>
    {revision !== task.revision && <p role="alert">Checkpoint changed. Close and review again.</p>}
    <Button disabled={busy || revision !== task.revision || !summary.trim() || length > 2000 || replies.some(s => !s.available)}
      onClick={() => data.project && save({ action: "coordinate", decision: "save", taskId: task.id, thread: task.thread,
        project: data.project, source: plan.source, revision: plan.revision, controlRevision: task.control?.revision,
        checkpointRevision: revision, summary })}>Add to checkpoint</Button>
  </div>;
}
