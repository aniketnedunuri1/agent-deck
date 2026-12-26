import { ListChecks, ThumbsDown, ThumbsUp } from "lucide-react";
import type { Permissions, Personal, Provider, Reasoning, Resident, Runner, Save, Task, Turn } from "@/lib/residents";
import { routePrompt, type RoutingContext } from "../../scripts/resident-routing.mjs";
import { permissionLabel, restricted } from "./resident-permissions";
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
  const local = routes.every(route => route.local);
  const blocked = routes.find(route => route.blocked);
  const warning = !local && cliOnly && members.some(member => member.provider === "compatible")
    ? "CLI only is enabled. Switch API agents to a CLI before sending."
    : blocked && (members.length > 1 ? blocked.member.name + " · " : "") + blocked.blocked;
  const labels = local ? ["Local lookup · " + routes[0].reason] : routes.map(({ member, effort, reason, blocked }) =>
    (members.length > 1 ? member.name + " · " : "") + describeRoute(member, effort, blocked ? "" : reason, personal));
  return { local, labels, warning };
}

export function RouteBar({ task, codex, preview, save, busy, lookup }: Controls & {
  task: Task; codex: boolean; preview: ReturnType<typeof previewRoutes>; lookup: () => void;
}) {
  return <div className="mb-2 space-y-1 text-xs">
    <div className="flex flex-wrap items-center justify-between gap-1">
      <Select value={task.reasoning} disabled={busy} onValueChange={value => {
        void save({ action: "reasoning", id: task.id, thread: task.thread, revision: task.revision, reasoning: value as Reasoning });
      }}>
        <SelectTrigger size="sm" className="text-xs" aria-label="Task reasoning">
          {codex ? "Task reasoning" : "Task routing"} <SelectValue />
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
      <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={lookup}
        title="Read the checkpoint without a model call"><ListChecks />Task status</Button>
    </div>
    <div className="max-h-[10dvh] overflow-y-auto text-muted-foreground wrap-anywhere">
      {preview.labels.map((label, index) => <p key={index}>{label}</p>)}
    </div>
    {preview.warning && <p className="text-destructive wrap-anywhere" role="alert">{preview.warning}</p>}
  </div>;
}

export function RunDetails({ turn, activity, helper }: { turn: Turn; activity: boolean; helper: boolean }) {
  const source = helper ? "Helper task" : turn.source === "user" ? "Direct message" : turn.source === "routine" ? "Routine" : "Group message";
  const details = [
    activity && source,
    turn.local ? turn.reason : describeRoute(turn, turn.effort, turn.reason),
    !turn.local && turn.durationMs != null && (turn.durationMs < 1000 ? turn.durationMs + "\u00a0ms" : (turn.durationMs / 1000).toFixed(1) + "\u00a0s"),
    turn.inputTokens != null && turn.inputTokens.toLocaleString() + " input tokens",
    turn.outputTokens != null && turn.outputTokens.toLocaleString() + " output tokens",
    activity && turn.rating && (turn.rating === 1 ? "Helpful" : "Needs work"),
  ];
  return <p className="text-xs text-muted-foreground wrap-anywhere">{details.filter(Boolean).join(" · ")}</p>;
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
