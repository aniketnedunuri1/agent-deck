import "server-only";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { scanSessions } from "./agents";
import { endAgentAndClose, invalidateTerminals } from "./ghostty";
import { invalidateScan } from "./state";

export async function deleteChat(target: Record<string, unknown>) {
  invalidateTerminals();
  const { sessions } = await scanSessions({ days: 30 });
  const chat = sessions.find((s) => s.key === target.key);
  if (!chat) throw new Error("Chat no longer exists. Refresh the list.");
  if (chat.pid !== target.pid || chat.terminalId !== target.terminalId ||
      typeof target.startedAt !== "number" || Math.abs(chat.startedAt - target.startedAt) > 2000 ||
      !!chat.transcript !== target.hasTranscript) {
    throw new Error("This chat changed. Check the refreshed session before deleting it.");
  }

  if (chat.transcript) {
    const root = chat.agent === "claude" ? ".claude/projects" : ".codex/sessions";
    const base = await fs.realpath(path.join(os.homedir(), root));
    const file = await fs.realpath(chat.transcript);
    const name = path.basename(file);
    const expected = chat.agent === "claude" ? name === chat.sessionId + ".jsonl"
      : name.startsWith("rollout-") && name.endsWith("-" + chat.sessionId + ".jsonl");
    if (!expected || file !== path.join(base, path.relative(path.join(os.homedir(), root), chat.transcript)) ||
        !file.startsWith(base + path.sep)) throw new Error("Couldn’t verify the transcript for this chat.");
  }

  if (chat.live) {
    if (!chat.terminalId || !chat.pid) throw new Error("Link the chat to its Ghostty terminal first.");
    const result = await endAgentAndClose(chat.pid, chat.terminalId);
    if (!result.ok) throw new Error(result.err || "Ghostty couldn’t close the terminal.");
  }
  if (chat.transcript) await fs.unlink(chat.transcript);
  invalidateScan();
}
