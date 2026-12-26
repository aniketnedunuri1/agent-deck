import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

registerHooks({
  resolve(specifier, context, next) {
    return next(specifier === "./sh" ? "./sh.ts" : specifier, context);
  },
});
const { readTranscript } = await import("../src/lib/server/transcript.ts");

async function parse(t, agent, entries) {
  const dir = await mkdtemp(join(tmpdir(), "deck-transcript-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "session.jsonl");
  await writeFile(file, entries.map(entry => JSON.stringify(entry)).join("\n"));
  return (await readTranscript(agent, file)).map(({ kind, name, text }) => [kind, name, text]);
}

test("Codex keeps the prompt and replaces the injected skill with activity", async t => {
  const message = (...parts) => ({ type: "response_item", payload: {
    type: "message", role: "user", content: parts.map(text => ({ type: "input_text", text })),
  } });
  const skill = "<skill>\n<name>ship</name>\n<path>/private/SKILL.md</path>\ninstructions</skill>";
  const expected = [["user", undefined, "$ship demo"], ["tool", "Skill", "ship"]];
  assert.deepEqual(await parse(t, "codex", [message("[$ship](/private/SKILL.md) demo"), message(skill)]), expected);
  assert.deepEqual(await parse(t, "codex", [message("$ship demo", skill)]), expected);
});

test("Claude keeps command arguments and hides expanded instructions in either message format", async t => {
  const command = "<command-message>ship</command-message><command-name>/ship</command-name><command-args>demo</command-args>";
  const skill = "Base directory for this skill: /private/ship\ninstructions";
  const user = content => ({ type: "user", message: { content } });
  const expected = [["user", undefined, "/ship demo"], ["tool", "Skill", "ship"]];
  assert.deepEqual(await parse(t, "claude", [user([command, skill].map(text => ({ type: "text", text })))]), expected);
  assert.deepEqual(await parse(t, "claude", [user(command), { ...user(skill), isMeta: true }]), expected);
});
