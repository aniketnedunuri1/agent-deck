import { Info, ListChecks, ThumbsDown, ThumbsUp } from "lucide-react";
import type { Permissions, Personal, Provider, Reasoning, Resident, Runner, Save, Task, Turn } from "@/lib/residents";
import { routePrompt, type RoutingContext } from "../../scripts/resident-routing.mjs";
import { permissionLabel, restricted } from "./resident-permissions";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "./ui/dialog";
import { Button } from "./ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";

export const providers: Record<Provider, string> = {
  codex: "Codex", claude: "Claude Code", compatible: "OpenAI compatible",
};

type Controls = { save: Save; busy: boolean };

export function describeRoute({ provider, model, runner, permissions, resolvedModel }: Pick<Turn, "provider" | "model" | "runner" | "permissions" | "resolvedModel">,
  effort: string, reason: string, defaults?: Personal) {
  const personal = permissions.config === "personal" ? defaults : undefined;
  return [
    provider === "compatible" ? "Compatible API" : providers[provider],
    provider === "codex" && (runner === "native" ? "Native session" : "Fresh CLI"),
    model ? model + (personal ? " (profile)" : "") : personal?.model ? personal.model + " (personal)" :
      resolvedModel || (runner === "native" ? "Account model at launch" : "CLI default"),
    effort ? effort + " effort" : personal?.effort ? personal.effort + " effort (personal)" : provider === "codex" && "Default effort",
    reason.replace(" · default effort", ""), provider === "codex" && permissionLabel(permissions),
  ].filter(Boolean).join(" · ");
}

export function previewRoutes(members: Resident[], prompt: string, reasoning: Reasoning, cliOnly: boolean,
  permissions: Permissions = restricted, personal?: Personal, runner: Runner = "exec",
  context?: RoutingContext, sessionModel?: string) {
  const routes = members.map(agent => {
    const member = { ...agent, permissions, runner, resolvedModel: runner === "native" ? sessionModel : undefined };
    return { member, ...routePrompt(member, prompt, reasoning, context) };
  });
  const local = routes.length > 0 && routes.every(route => route.local);
  const blocked = routes.find(route => route.blocked);
  const warning = !local && cliOnly && members.some(member => member.provider === "compatible")
    ? "CLI only is enabled. Switch API agents to a CLI before sending."
    : blocked && (members.length > 1 ? blocked.member.name + " · " : "") + blocked.blocked;
  const labels = local ? ["Local lookup · " + routes[0].reason] : routes.map(({ member, effort, reason, blocked }) =>
    (members.length > 1 ? member.name + " · " : "") + describeRoute(member, effort, blocked ? "" : reason, personal));
  const first = routes[0];
  const fallback = first?.member.permissions.config === "personal" ? personal?.effort : undefined;
  const summary = local ? "Local lookup" : members.some(member => member.provider === "compatible")
    ? "Includes API" : routes.length !== 1 ? "Routing" : first.member.provider !== "codex"
      ? providers[first.member.provider] : (first.effort || fallback || "Default") + " effort";
  return { local, labels, warning, summary };
}

export function RouteBar({ task, codex, preview, save, busy, lookup }: Controls & {
  task: Task; codex: boolean; preview: ReturnType<typeof previewRoutes>; lookup: () => void;
}) {
  return <div className="mb-2 space-y-1 text-xs">
    <div className="flex flex-wrap items-center gap-1">
      <Select value={task.reasoning} disabled={busy} onValueChange={value => {
        void save({ action: "reasoning", id: task.id, thread: task.thread, revision: task.revision, reasoning: value as Reasoning });
      }}>
        <SelectTrigger size="sm" className="text-xs" aria-label="Task reasoning" title={codex ? "Task reasoning" : "Task routing"}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper" side="top">
          <SelectItem value="auto">Auto</SelectItem>
          <SelectItem value="default">Provider default</SelectItem>
          {(codex || !["auto", "default"].includes(task.reasoning)) && <>
            <SelectItem disabled={!codex} value="low">Codex low</SelectItem>
            <SelectItem disabled={!codex} value="medium">Codex medium</SelectItem>
            <SelectItem disabled={!codex} value="high">Codex high</SelectItem>
          </>}
        </SelectContent>
      </Select>
      <Dialog>
        <DialogTrigger asChild>
          <Button type="button" size="sm" variant="ghost" className="px-1.5 text-xs text-muted-foreground" title="View routing details">
            <Info />{preview.summary}
          </Button>
        </DialogTrigger>
        <DialogContent className="max-h-[80dvh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Message routing</DialogTitle>
            <DialogDescription>{preview.local ? "This lookup uses the saved task checkpoint." :
              "Auto chooses effort based on your message and task. Use the reasoning menu to override it."}</DialogDescription>
          </DialogHeader>
          {preview.labels.map((label, index) => <p key={index} className="text-sm wrap-anywhere">{label}</p>)}
        </DialogContent>
      </Dialog>
      <Button type="button" size="sm" variant="ghost" className="ml-auto px-1.5 text-xs" disabled={busy} onClick={lookup}
        title="Read the checkpoint without a model call"><ListChecks />Task status</Button>
    </div>
    {preview.warning && <p className="text-destructive wrap-anywhere" role="alert">{preview.warning}</p>}
  </div>;
}

export function RunDetails({ turn, activity, helper }: { turn: Turn; activity: boolean; helper: boolean }) {
  const source = helper ? "Helper task" : turn.source === "user" ? "Direct message" : turn.source === "routine" ? "Routine" : "Group message";
  const details = [
    activity && source,
    turn.local ? turn.reason : describeRoute(turn, turn.effort, turn.reason),
    turn.totalMs != null && "Total " + (turn.totalMs / 1000).toFixed(1) + " s",
    turn.queueMs != null && "Queue " + turn.queueMs + " ms",
    turn.setupMs != null && "Setup " + turn.setupMs + " ms",
    turn.answerReadyMs != null && "Provider reply ready " + turn.answerReadyMs + " ms",
    turn.firstAnswerMs != null && "First answer text " + turn.firstAnswerMs + " ms",
    turn.firstActivityMs != null && "First activity " + turn.firstActivityMs + " ms",
    !turn.local && turn.durationMs != null && (turn.durationMs < 1000 ? turn.durationMs + "\u00a0ms" : (turn.durationMs / 1000).toFixed(1) + "\u00a0s"),
    turn.inputTokens != null && turn.inputTokens.toLocaleString() + " input tokens",
    turn.outputTokens != null && turn.outputTokens.toLocaleString() + " output tokens",
    activity && turn.rating && (turn.rating === 1 ? "Helpful" : "Needs work"),
  ];
  if (turn.local && !activity) return null;
  return <details className="text-xs text-muted-foreground wrap-anywhere">
    <summary className="w-fit cursor-pointer hover:text-foreground">
      {turn.local ? "Local lookup" : "Run details"}{turn.effort && " · " + turn.effort + " effort"}
    </summary>
    <p className="mt-1 leading-relaxed">{details.filter(Boolean).join(" · ")}</p>
  </details>;
}

export function RateReply({ turn, busy, save }: Controls & { turn: Turn }) {
  return <>
    {[1, -1].map(value => {
      const label = value === 1 ? "Helpful" : "Needs work";
      const selected = turn.rating === value;
      return <Button key={value} disabled={busy} variant={selected ? "secondary" : "ghost"} size="icon-sm"
        aria-label={label} aria-pressed={selected} title={label + " · Saved locally"}
        onClick={() => save({ action: "rate", id: turn.id, rating: selected ? null : value })}>
        {value === 1 ? <ThumbsUp /> : <ThumbsDown />}
      </Button>;
    })}
  </>;
}
