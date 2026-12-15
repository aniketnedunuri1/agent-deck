import type { Session } from "../types";

type Signal = Pick<Session, "attention" | "finishedAt">;
const prompts = new Set(["request_user_input", "request_user_input_async", "request_permissions",
  "exec_approval_request", "apply_patch_approval_request"]);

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
      if (p.type === "approval_response" || p.type === "user_input_response") answered = true;
      if (prompts.has(p.type) && !answered && !resolved.has(p.call_id)) return {attention:"input"};
    }
    if (e.type !== "response_item") continue;
    if (p.type === "message" && p.role === "user") return {};
    if (p.type === "function_call_output" || p.type === "custom_tool_call_output") {
      // Async tools acknowledge delivery before the user answers.
      if (!/^\s*\{\s*"accepted"\s*:\s*true\s*\}\s*$/.test(p.output)) resolved.add(p.call_id);
    }
    if ((p.type === "function_call" || p.type === "custom_tool_call") && prompts.has(p.name)
        && !answered && !resolved.has(p.call_id)) return {attention:"input"};
  }
  return {};
}
