import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

const run = (cmd, ...args) => execFileSync(cmd, args, {
  encoding: "utf8", stdio: ["ignore", "pipe", "inherit"],
}).trimEnd();
const git = (...args) => run("git", ...args);
const repo = "aniketnedunuri1/agent-deck";
const api = (path, ...args) => JSON.parse(run("gh", "api", "repos/" + repo + path, ...args));
const status = () => git("status", "--porcelain", "-uall");

function ship() {
  if (Number(process.versions.node.split(".")[0]) < 24) throw Error("Use Node 24 to run the tests.");
  for (const mode of ["--fetch", "--push"]) {
    const url = git("remote", "get-url", ...(mode === "--push" ? [mode] : []), "origin");
    if (!["https://github.com/", "git@github.com:"].some(prefix => url.replace(/\.git$/, "") === prefix + repo))
      throw Error("Expected origin to point to " + repo);
  }
  const start = git("branch", "--show-current");
  if (!start || git("ls-files", "-u")) throw Error("Finish resolving Git changes on a branch first.");
  git("fetch", "origin", "main");
  const base = git("rev-parse", "origin/main");
  const head = git("rev-parse", "HEAD");
  if (git("merge-base", base, head) !== base) throw Error("Update your branch with origin/main first.");
  const changes = status();
  if (!changes && base === head) return console.log("Already up to date.");
  if (changes) console.log(changes);
  const branch = start.startsWith("ship/") ? start : "ship/" + randomUUID();
  if (branch !== start) git("switch", "-c", branch);
  if (changes) {
    git("add", "-A");
    const files = git("diff", "--cached", "--name-only").split("\n");
    const title = process.argv[2] || "Update " + files.slice(0, 2).join(", ") +
      (files.length > 2 ? " and " + (files.length - 2) + " more files" : "");
    git("commit", "-m", title);
  }
  const sha = git("rev-parse", "HEAD");
  const range = base + ".." + sha;
  git("diff", "--check", range);
  for (const args of [["test"], ["exec", "--", "tsc", "--noEmit"]])
    execFileSync("npm", args, { stdio: "inherit" });
  if (status() || git("rev-parse", "HEAD") !== sha || git("branch", "--show-current") !== branch)
    throw Error("Checkout changed during checks. Review and retry.");
  const title = git("log", "-1", "--format=%s", sha);
  const body = [
    "## Summary", git("log", "--reverse", "--format=- %s%n%b", range),
    "## Changes", "```\n" + git("diff", "--stat", range) + "\n```",
    "## Checks passed", "- npm test\n- tsc --noEmit\n- git diff --check",
  ].join("\n\n");
  git("push", "origin", sha + ":refs/heads/" + branch);
  const existing = api("/pulls?state=open&base=main&head=aniketnedunuri1:" + encodeURIComponent(branch))[0];
  const pr = existing
    ? api("/pulls/" + existing.number, "-X", "PATCH", "-f", "title=" + title, "-f", "body=" + body)
    : api("/pulls", "-f", "head=" + branch, "-f", "base=main", "-f", "title=" + title, "-f", "body=" + body);
  console.log(pr.html_url);
  if (pr.draft || pr.base.ref !== "main" || pr.head.sha !== sha) throw Error("Review the PR before merging.");
  const result = api("/pulls/" + pr.number + "/merge", "-X", "PUT", "-f", "sha=" + sha, "-f", "merge_method=merge");
  if (!result.merged) throw Error(result.message);
  console.log("Merged into main", result.sha);
  git("fetch", "origin", "main");
  if (status() || git("branch", "--show-current") !== branch || git("rev-parse", "HEAD") !== sha)
    return console.log("Checkout changed. Left it in place.");
  git("switch", start.startsWith("ship/") ? "main" : start);
  git("merge", "--ff-only", "origin/main");
}

try {
  ship();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
