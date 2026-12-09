import "server-only";
import { promises as fs } from "node:fs";
import { jsonLines, readTail } from "./sh";
import type { AgentId, ChatItem } from "../types";

const MAX_BYTES = 6 * 1024 * 1024;
const cap = (s: string, n = 4000) => (s.length > n ? s.slice(0, n) + `\n… (${s.length - n} more chars)` : s);

function toolInputSummary(name: string, input: any): string {
  if (input == null) return "";
  if (typeof input === "string") return input;
  const pick = input.command ?? input.cmd ?? input.file_path ?? input.path ?? input.pattern ?? input.url ?? input.query ?? input.description;
  if (typeof pick === "string") return pick;
  return JSON.stringify(input, null, 2);
}

function resultText(c: any): string {
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map((b) => (typeof b === "string" ? b : b?.text ?? (b?.type === "image" ? "[image]" : ""))).join("\n");
  if (c && typeof c === "object") return c.output ?? c.text ?? JSON.stringify(c);
  return "";
}

function parseClaude(entries: any[]): ChatItem[] {
  const out: ChatItem[] = [];
  for (const e of entries) {
    if (e.isSidechain) continue;
    const ts = e.timestamp ? Date.parse(e.timestamp) : undefined;
    const content = e.message?.content;
    if (e.type === "user") {
      if (typeof content === "string") {
        if (e.isMeta || content.startsWith("<local-command-caveat") || content.startsWith("<system-reminder")) continue;
        const cmd = content.match(/<command-name>([^<]+)<\/command-name>/);
        out.push({ kind: "user", text: cmd ? cmd[1] : content, ts });
      } else if (Array.isArray(content)) {
        // One bubble per message: image placeholders first, then the typed text.
        const parts: string[] = [];
        for (const b of content) {
          if (b.type === "text" && !e.isMeta && !b.text.startsWith("<system-reminder") && !b.text.startsWith("Base directory for this skill"))
            parts.push(b.text);
          else if (b.type === "image") parts.unshift("[image]");
          else if (b.type === "tool_result") out.push({ kind: "result", text: cap(resultText(b.content), 3000), ts });
        }
        // Claude writes "[Image #1]" into the text for each attachment; the placeholder line covers it.
        const text = parts.join("\n").replace(/\[Image #\d+\]\s*/g, "").trim();
        if (text) out.push({ kind: "user", text, ts });
      }
    } else if (e.type === "assistant" && Array.isArray(content)) {
      for (const b of content) {
        if (b.type === "text" && b.text.trim()) out.push({ kind: "assistant", text: b.text, ts });
        else if (b.type === "tool_use") out.push({ kind: "tool", name: b.name, text: cap(toolInputSummary(b.name, b.input), 1500), ts });
      }
    }
  }
  return out;
}

function parseCodex(entries: any[]): ChatItem[] {
  const out: ChatItem[] = [];
  for (const e of entries) {
    if (e.type !== "response_item") continue;
    const p = e.payload;
    const ts = e.timestamp ? Date.parse(e.timestamp) : undefined;
    if (p.type === "message" && (p.role === "user" || p.role === "assistant")) {
      const text = (p.content ?? []).map((c: any) => (c.type === "input_image" ? "[image]" : c.text ?? "")).join("\n");
      if (!text.trim() || (p.role === "user" && /^<(?:environment_context|permissions instructions|skills_instructions|user_instructions|turn_aborted|subagent_notification)(?:[ >])/.test(text.trimStart()))) continue;
      out.push({ kind: p.role, text, ts });
    } else if (p.type === "function_call" || p.type === "custom_tool_call" || p.type === "local_shell_call") {
      let input: any = p.arguments ?? p.input ?? p.action;
      if (typeof input === "string") {
        try {
          input = JSON.parse(input);
        } catch {}
      }
      out.push({ kind: "tool", name: p.name ?? "shell", text: cap(toolInputSummary(p.name, input), 1500), ts });
    } else if (p.type === "function_call_output" || p.type === "custom_tool_call_output") {
      out.push({ kind: "result", text: cap(resultText(p.output), 3000), ts });
    }
  }
  return out;
}

// The open chat polls about once a second; only re-parse when the file actually changed.
const cache = new Map<string, { key: string; items: ChatItem[] }>();

export async function readTranscript(agent: AgentId, file: string, limit = 400) {
  const st = await fs.stat(file);
  const key = `${st.mtimeMs}:${st.size}`;
  const hit = cache.get(file);
  if (hit?.key === key) return hit.items;
  const entries = jsonLines(await readTail(file, MAX_BYTES));
  const items = (agent === "claude" ? parseClaude(entries) : agent === "codex" ? parseCodex(entries) : []).slice(-limit);
  cache.set(file, { key, items });
  return items;
}
