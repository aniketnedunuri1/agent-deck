import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { realpathSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { shipProject } from "../src/lib/server/ship.ts";

test("preview, reject stale approval, publish reviewed commit and retry a blocked PR", async (t) => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "deck-ship-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trimEnd();
  git("init", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("commit", "--allow-empty", "-m", "initial");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const repo = { full_name: "example/project" };
  let pull,
    pushed,
    blocked = true;
  const run = async (cwd, [tool, ...args], index) => {
    assert.equal(cwd, dir);
    if (tool === "git") {
      if (args[0] === "remote") return "git@github.com:example/project.git";
      if (args[0] === "fetch") return "";
      if (args[0] === "push") {
        assert.equal(args[1], "git@github.com:example/project.git");
        pushed = args[2].split(":")[0];
        return "";
      }
      if (!index) return git(...args);
      return execFileSync(tool, args, {
        cwd,
        encoding: "utf8",
        env: { ...process.env, GIT_INDEX_FILE: index },
      }).trimEnd();
    }
    assert.equal(tool, "gh");
    if (args[1].includes("?")) return JSON.stringify(pull ? [pull] : []);
    if (args[1].endsWith("/merge")) {
      assert.ok(args.includes("sha=" + pushed));
      if (blocked) throw Error("Required review");
      git("update-ref", "refs/remotes/origin/main", pushed);
      return '{"merged":true}';
    }
    assert.ok(args.some((a) => a.startsWith("body=Reviewed change") && a.includes("note.txt")));
    pull = {
      number: 42,
      base: { ref: "main", repo },
      head: { sha: pushed, ref: args.find((a) => a.startsWith("head=")).slice(5), repo },
    };
    return JSON.stringify(pull);
  };
  const chat = { cwd: dir, sessionId: "chat", agent: "codex", transcript: join(dir, ".git", "chat.jsonl") };
  function record(text) {
    writeFileSync(
      chat.transcript,
      [
        { type: "session_meta", payload: { id: "chat", cwd: dir } },
        {
          type: "response_item",
          payload: { type: "message", role: "user", content: [{ text: "other.txt" }] },
        },
        {
          type: "response_item",
          payload: {
            type: "custom_tool_call",
            name: "apply_patch",
            call_id: "1",
            input: "*** Begin Patch\n*** Add File: note.txt\n+" + text + "\n*** End Patch",
          },
        },
        {
          type: "response_item",
          payload: {
            type: "custom_tool_call_output",
            call_id: "1",
            output: "Success. Updated the following files:",
          },
        },
      ]
        .map((e) => JSON.stringify(e))
        .join("\n"),
    );
  }
  record("one");
  const preview = async () => (await shipProject(chat, undefined, run)).preview;
  assert.equal((await preview()).files, "");
  writeFileSync(join(dir, "note.txt"), "one\n");
  const first = await preview();
  assert.equal(git("status", "--porcelain"), "?? note.txt");
  writeFileSync(join(dir, "note.txt"), "two\n");
  assert.equal((await preview()).files, "");
  await assert.rejects(shipProject(chat, first, run), /changed/);
  assert.equal(pushed, undefined);
  record("two");
  writeFileSync(join(dir, "other.txt"), "unrelated");
  git("add", "other.txt");
  writeFileSync(join(dir, "untracked.txt"), "private");
  assert.equal((await preview()).files, "A\tnote.txt");
  const result = await shipProject(chat, { ...(await preview()), description: "Reviewed change" }, run);
  assert.equal(result.url, "https://github.com/example/project/pull/42");
  assert.equal(result.message, "Required review");
  assert.equal(git("show", pushed + ":note.txt"), "two");
  assert.equal(git("ls-tree", "--name-only", pushed), "note.txt");
  assert.equal(git("diff", "--cached", "--name-only"), "other.txt");
  git("reset", "HEAD", "--", "other.txt");
  blocked = false;
  assert.equal((await shipProject(chat, await preview(), run)).merged, true);
  assert.equal(git("status", "--porcelain"), "?? other.txt\n?? untracked.txt");
});

test("replay only this chat's edits against main, even with local commits", async (t) => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "deck-scope-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = async (cwd, [tool, ...args], index) => {
    if (args[0] === "remote") return "git@github.com:example/project.git";
    if (args[0] === "fetch") return "";
    return execFileSync(tool, args, {
      cwd,
      encoding: "utf8",
      env: index ? { ...process.env, GIT_INDEX_FILE: index } : process.env,
    }).trimEnd();
  };
  const git = (...args) => run(dir, ["git", ...args]);
  await git("init", "-b", "main");
  await git("config", "user.name", "Test");
  await git("config", "user.email", "test@example.com");
  const file = join(dir, "shared.txt");
  writeFileSync(file, "first\nsecond\n");
  await git("add", "shared.txt");
  await git("commit", "-m", "initial");
  await git("update-ref", "refs/remotes/origin/main", "HEAD");
  writeFileSync(join(dir, "elsewhere"), "another session");
  await git("add", "elsewhere");
  await git("commit", "-m", "unrelated");
  const chat = { agent: "codex", sessionId: "a", cwd: dir, transcript: join(dir, ".git", "session") };
  const patch = "*** Begin Patch\n*** Update File: shared.txt\n@@\n-first\n+mine\n second\n*** End Patch";
  writeFileSync(
    chat.transcript,
    [
      { type: "session_meta", payload: { id: "a", cwd: dir } },
      {
        type: "response_item",
        payload: {
          type: "custom_tool_call",
          name: "exec",
          call_id: "x",
          input: "text(await tools.apply_patch(`" + patch + "`))",
        },
      },
      {
        type: "response_item",
        payload: {
          type: "custom_tool_call_output",
          call_id: "x",
          output: [{ text: "Script completed\nOutput:" }, { text: "{}" }],
        },
      },
    ]
      .map((e) => JSON.stringify(e))
      .join("\n"),
  );
  const preview = async () => (await shipProject(chat, undefined, run)).preview;
  writeFileSync(file, "mine\nsecond\n");
  assert.equal((await preview()).files, "M\tshared.txt");
  writeFileSync(file, "mine\nother chat\n");
  assert.equal((await preview()).files, "");
  await assert.rejects(shipProject({ ...chat, sessionId: "b" }, undefined, run), /does not match/);
  chat.agent = "claude";
  writeFileSync(
    chat.transcript,
    [
      {
        sessionId: "a",
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "1",
              name: "Edit",
              input: { file_path: file, old_string: "first", new_string: "mine" },
            },
          ],
        },
      },
      { sessionId: "a", type: "user", message: { content: [{ type: "tool_result", tool_use_id: "1" }] } },
    ]
      .map((e) => JSON.stringify(e))
      .join("\n"),
  );
  assert.equal((await preview()).files, "");
  writeFileSync(file, "mine\nsecond\n");
  assert.equal((await preview()).files, "M\tshared.txt");
});
