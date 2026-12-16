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
  const preview = async () => (await shipProject(dir, undefined, run)).preview;
  assert.equal((await preview()).files, "");
  writeFileSync(join(dir, "note.txt"), "one");
  const first = await preview();
  assert.equal(git("status", "--porcelain"), "?? note.txt");
  writeFileSync(join(dir, "note.txt"), "two");
  await assert.rejects(shipProject(dir, first, run), /changed/);
  assert.equal(pushed, undefined);
  const result = await shipProject(dir, { ...(await preview()), description: "Reviewed change" }, run);
  assert.equal(result.url, "https://github.com/example/project/pull/42");
  assert.equal(result.message, "Required review");
  assert.equal(git("show", pushed + ":note.txt"), "two");
  blocked = false;
  assert.equal((await shipProject(dir, await preview(), run)).merged, true);
  assert.equal(git("status", "--porcelain"), "");
});
