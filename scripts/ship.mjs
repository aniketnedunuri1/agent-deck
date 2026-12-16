import { glob } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { shipProject } from "../src/lib/server/ship.ts";

async function ship() {
  const sessionId = process.env.CODEX_THREAD_ID;
  if (!sessionId || !/^[0-9a-f-]{36}$/i.test(sessionId))
    throw Error("No active Codex chat. Use Ship to main inside the desired Agent Deck chat.");
  const sessions = join(process.env.CODEX_HOME || join(homedir(), ".codex"), "sessions");
  const matches = [];
  for await (const file of glob("**/rollout-*-" + sessionId + ".jsonl", { cwd: sessions }))
    matches.push(join(sessions, file));
  if (matches.length !== 1) throw Error("Could not identify a unique transcript for this chat.");
  const chat = { cwd: process.cwd(), agent: "codex", sessionId, transcript: matches[0] };
  const { preview } = await shipProject(chat);
  if (preview.skipped) console.log("Unverified files skipped:", preview.skipped);
  if (!preview.files) throw Error("No verified changes from this chat to ship.");
  console.log(preview.files);
  const title = process.argv[2] || preview.title;
  const result = await shipProject(chat, { token: preview.token, title, description: title });
  console.log(result.url, result.message);
  if (!result.merged) process.exitCode = 1;
}

ship().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
