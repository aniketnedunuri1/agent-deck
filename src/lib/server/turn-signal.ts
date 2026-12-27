import { parse, type ObjectExpression } from "acorn";
import type { Session } from "../types";

type Signal = Pick<Session, "attention" | "finishedAt" | "approval"> & { requestedAt?: number };
const prompts = new Set(["request_user_input", "request_user_input_async", "request_permissions",
  "exec_approval_request", "apply_patch_approval_request"]);

function reason(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 500) : "Review the permission request in the terminal.";
}

// Codex wraps shell calls in JavaScript. Inspect literal options without executing
// the transcript or matching examples embedded inside a shell command.
function wrappedApproval(node: any): string | undefined {
  if (!node || typeof node !== "object") return;
  if (node.type === "CallExpression" && node.callee.object?.name === "tools" &&
      node.callee.property?.name === "exec_command" && node.arguments[0]?.type === "ObjectExpression") {
    const options = new Map<string, unknown>();
    for (const prop of (node.arguments[0] as ObjectExpression).properties) {
      if (prop.type !== "Property" || prop.computed || prop.value.type !== "Literal") continue;
      const key = prop.key.type === "Identifier" ? prop.key.name : prop.key.type === "Literal" ? prop.key.value : null;
      if (typeof key === "string") options.set(key, prop.value.value);
    }
    if (options.get("sandbox_permissions") === "require_escalated") return reason(options.get("justification"));
  }
  for (const child of Object.values(node)) {
    const found = wrappedApproval(child);
    if (found) return found;
  }
}

function toolArguments(p: any) {
  try {
    return typeof p.arguments === "string" ? JSON.parse(p.arguments) : p.arguments;
  } catch { return undefined; }
}

function escalation(p: any) {
  try {
    if (p.name === "exec" && typeof p.input === "string" && p.input.includes("require_escalated")) {
      return wrappedApproval(parse(p.input, { ecmaVersion: "latest", sourceType: "module" }));
    }
    if (p.name === "exec_command" || p.name === "shell" || p.name === "shell_command") {
      const args = toolArguments(p);
      if (args?.sandbox_permissions === "require_escalated") return reason(args.justification);
    }
  } catch { /* Partial or malformed tool input. */ }
}

// Evaluate on each scan, even if the transcript summary is cached. Remembered
// permissions usually produce a result immediately without showing a prompt.
export function liveSignal(signal: Signal, now = Date.now()) {
  if (signal.requestedAt && now - signal.requestedAt < 2000) return {};
  return { attention: signal.attention, approval: signal.approval };
}

// Only consider the latest turn. Tool failures may be recovered by the agent.
export function turnSignal(agent: "codex" | "claude", tail: any[]): Signal {
  const resolved = new Set<string>();
  let answered = false;
  for (let i = tail.length - 1; i >= 0; i--) {
    const e = tail[i];
    if (!e || e.isSidechain) continue;
    const finishedAt = Date.parse(e.timestamp) || undefined;
    if (agent === "claude") {
      if (e.type === "user" && !e.isMeta) return {};
      if (e.type !== "assistant") continue;
      if (e.isApiErrorMessage || e.message?.stop_reason === "error") return { attention: "error" };
      if (e.message?.stop_reason === "end_turn") return { finishedAt };
      const blocks = e.message?.content;
      if (Array.isArray(blocks) && blocks.some(b => b?.type === "tool_use" &&
        (b.name === "AskUserQuestion" || b.name === "ExitPlanMode"))) return { attention: "input" };
      continue;
    }
    const p = e.payload;
    if (!p) continue;
    if (e.type === "event_msg") {
      if (p.type === "task_complete") return { finishedAt };
      if (p.type === "task_started" || p.type === "turn_aborted") return {};
      if (p.type === "task_failed" || (p.type === "error" && !p.will_retry)) return {attention:"error"};
      if (p.type === "approval_response" || p.type === "user_input_response") {
        if (p.call_id) resolved.add(p.call_id);
        else answered = true;
      }
      if (prompts.has(p.type) && !answered && !resolved.has(p.call_id))
        return p.type.includes("approval") || p.type === "request_permissions"
          ? { attention: "input", approval: reason(p.reason ?? p.justification) } : { attention: "input" };
    }
    if (e.type !== "response_item") continue;
    if (p.type === "message" && p.role === "user") return {};
    if (p.type === "function_call_output" || p.type === "custom_tool_call_output") {
      // Async tools acknowledge delivery before the user answers.
      if (!/^\s*\{\s*"accepted"\s*:\s*true\s*\}\s*$/.test(p.output)) resolved.add(p.call_id);
    }
    if ((p.type === "function_call" || p.type === "custom_tool_call") && !answered && !resolved.has(p.call_id)) {
      if (p.name === "request_permissions") return { attention: "input", approval: reason(toolArguments(p)?.justification) };
      if (prompts.has(p.name)) return { attention: "input" };
      const approval = escalation(p);
      if (approval) return { attention: "input", approval, requestedAt: finishedAt };
    }
  }
  return {};
}
