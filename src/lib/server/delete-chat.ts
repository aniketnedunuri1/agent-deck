import "server-only";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { scanSessions } from "./agents";
import { invalidateTerminals } from "./ghostty";
import { osascript } from "./sh";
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
    const result = await osascript(`on run argv
      tell application "Ghostty" to close (first terminal whose id is (item 1 of argv))
    end run`, [chat.terminalId]);
    if (!result.ok) throw new Error(result.err || "Ghostty couldn’t close the terminal.");
    invalidateTerminals();
    // Ghostty can ask for confirmation. Keep the history until the agent has exited.
    for (let i = 0; ; i++) {
      try { process.kill(chat.pid, 0); } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") break;
        throw error;
      }
      if (i === 40) throw new Error("The agent is still running. Check Ghostty for a close prompt, then retry deletion.");
      await delay(250);
    }
  }
  if (chat.transcript) await fs.unlink(chat.transcript);
  invalidateScan();
}
