import "server-only";
import { promises as fs } from "node:fs";
import { jsonLines, readTail } from "./sh";
import type { AgentId, ChatItem } from "../types";

const MAX_BYTES = 6 * 1024 * 1024;
const cap = (s: string, n = 4000) => (s.length > n ? s.slice(0, n) + `\n… (${s.length - n} more chars)` : s);

function toolInputSummary(name: string, input: any): string {
  if (input == null) return "";
  if (typeof input === "string") return input;
  if (name === "Skill" && typeof input.skill === "string") return input.skill;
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

// The Codex wrapper returns shell metadata in its own text block.
function processResult(output: unknown): Partial<ChatItem> {
  const blocks = Array.isArray(output) ? output.map(b => b?.text) : [output];
  const records = blocks.flatMap(block => {
    try {
      const value = typeof block === "string" ? JSON.parse(block) : block;
      return value && typeof value.chunk_id === "string" && typeof value.output === "string" ? [value] : [];
    } catch { return []; }
  });
  if (records.length !== 1) return {};
  const [record] = records;
  return {
    exitCode: typeof record.exit_code === "number" ? record.exit_code : undefined,
    processId: typeof record.session_id === "number" ? record.session_id : undefined,
    outputPreview: record.output.trim().slice(-400),
  };
}

function commandInfo(name: string, input: unknown): Partial<ChatItem> {
  if (input && typeof input === "object") {
    if ("cmd" in input && typeof input.cmd === "string") return { command: cap(input.cmd, 6000) };
    if ("command" in input && typeof input.command === "string") return { command: cap(input.command, 6000) };
    if (name === "write_stdin" && "session_id" in input && typeof input.session_id === "number") return { processId: input.session_id };
  }
  if (name !== "exec" || typeof input !== "string") return {};
  const commands = [...input.matchAll(/tools\.exec_command\(\s*\{\s*cmd\s*:\s*(?:"((?:\\.|[^"\\])*)"|`([^`]*)`|'([^']*)')/g)];
  if (commands.length) return { command: cap(commands.map(m => m[2] ?? m[3] ?? m[1].replace(/\\n/g, "\n")).join("\n"), 6000) };
  const poll = input.match(/tools\.write_stdin\(\s*\{\s*session_id\s*:\s*(\d+)/);
  return poll ? { processId: Number(poll[1]) } : {};
}

// Both CLIs can repeat attachment labels inside the typed part of a user turn.
function imagePrompt(parts: string[], images: number) {
  if (!images) return parts.join("\n");
  const body = parts.filter((part) => !/^\[Image: source: [^\n]+\]$/.test(part.trim())).join("\n");
  return [...Array<string>(images).fill("[image]"), body.replace(/\[Image #\d+\]/g, "").trim()].filter(Boolean).join("\n");
}

function parseClaude(entries: any[], includeSidechain: boolean): ChatItem[] {
  const out: ChatItem[] = [];
  for (const e of entries) {
    if (e.isSidechain && !includeSidechain) continue;
    const ts = e.timestamp ? Date.parse(e.timestamp) : undefined;
    const content = e.message?.content;
    if (e.type === "user") {
      const blocks = typeof content === "string" ? [{ type: "text", text: content }] : content;
      if (!Array.isArray(blocks)) continue;
      const parts: string[] = [];
      let images = 0;
      let skill: string | undefined;
      for (const b of blocks) {
        if (b.type === "tool_result") {
          out.push({ kind: "result", callId: b.tool_use_id, toolError: b.is_error === true, text: cap(resultText(b.content), 3000), ts });
        } else if (b.type === "image") images++;
        else if (b.type === "text") {
          const body = b.text.trimStart();
          if (body.startsWith("Base directory for this skill")) {
            skill = body.split("\n", 1)[0].trim().replace(/\/+$/, "").split("/").pop();
            continue;
          }
          if (e.isMeta || /^<(system-reminder|local-command-)/.test(body)) continue;
          const command = body.startsWith("<command-") && body.match(/<command-name>([^<]+)<\/command-name>/);
          if (command) {
            const args = body.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1];
            parts.push([command[1], args].filter(Boolean).join(" "));
          } else parts.push(b.text);
        }
      }
      const text = imagePrompt(parts, images).trim();
      if (text) out.push({ kind: "user", messageId: e.uuid, text, ts });
      if (skill && !out.slice(-2).some(item => item.callId && item.name === "Skill" && item.text === skill))
        out.push({ kind: "tool", name: "Skill", text: skill, ts });
    } else if (e.type === "assistant" && Array.isArray(content)) {
      for (const b of content) {
        if (b.type === "text" && b.text.trim()) out.push({ kind: "assistant", finalReply: e.message?.stop_reason === "end_turn", text: b.text, ts });
        else if (b.type === "tool_use") out.push({ kind: "tool", callId: b.id, name: b.name, ...commandInfo(b.name, b.input), text: cap(toolInputSummary(b.name, b.input), 1500), ts });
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
      const parts: string[] = [];
      let images = 0;
      const skills: string[] = [];
      for (const block of p.content ?? []) {
        if (p.role === "user" && block.text?.trimStart().startsWith("<skill>")) {
          const name = block.text.match(/<name>([^<]+)<\/name>/)?.[1]?.trim();
          if (name) skills.push(name);
          continue;
        }
        // Codex logs project instructions as user input alongside the environment.
        if (p.role === "user" && typeof block.text === "string" &&
            /^# AGENTS\.md instructions for [^\n]+\n\s*<INSTRUCTIONS>/.test(block.text.trimStart())) continue;
        if (p.role === "user" && block.type === "input_image") images++;
        else if (typeof block.text === "string" && !(p.role === "user" && /^<\/?image(?:\s[^>]*)?>$/.test(block.text.trim())))
          parts.push(p.role === "user" ? block.text.replace(/\[(\$[\w.:-]+)\]\([^\n)]*\/SKILL\.md\)/g, "$1") : block.text);
      }
      const text = imagePrompt(parts, images);
      if (text.trim() && !(p.role === "user" && /^<(?:environment_context|permissions instructions|skills_instructions|user_instructions|turn_aborted|subagent_notification)(?:[ >])/.test(text.trimStart())))
        out.push({ kind: p.role, messageId: p.id, finalReply: p.phase === "final_answer", text, ts });
      for (const name of skills) out.push({ kind: "tool", name: "Skill", text: name, ts });
    } else if (p.type === "function_call" || p.type === "custom_tool_call" || p.type === "local_shell_call") {
      let input: any = p.arguments ?? p.input ?? p.action;
      if (typeof input === "string") {
        try {
          input = JSON.parse(input);
        } catch {}
      }
      out.push({ kind: "tool", callId: p.call_id, name: p.name ?? "shell", ...commandInfo(p.name, input), text: cap(toolInputSummary(p.name, input), 1500), ts });
    } else if (p.type === "function_call_output" || p.type === "custom_tool_call_output") {
      out.push({ kind: "result", callId: p.call_id, ...processResult(p.output), text: cap(resultText(p.output), 3000), ts });
    }
  }
  return out;
}

// The open chat polls about once a second; only re-parse when the file actually changed.
const cache = new Map<string, { key: string; items: ChatItem[] }>();

export async function readTranscript(agent: AgentId, file: string, includeSidechain = false) {
  const st = await fs.stat(file);
  const key = `${st.mtimeMs}:${st.size}:${includeSidechain}`;
  const hit = cache.get(file);
  if (hit?.key === key) return hit.items;
  const entries = jsonLines(await readTail(file, MAX_BYTES));
  const items = (agent === "claude" ? parseClaude(entries, includeSidechain) : agent === "codex" ? parseCodex(entries) : []).slice(-400);
  cache.set(file, { key, items });
  return items;
}
