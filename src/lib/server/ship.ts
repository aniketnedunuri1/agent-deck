import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

type Input = { token: string; title: string; description: string };
const busy = new Set<string>();

async function command(cwd: string, args: string[], index?: string) {
  const env = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GH_PROMPT_DISABLED: "1",
    PATH: [process.env.PATH, "/opt/homebrew/bin", "/usr/local/bin"].join(":"),
    ...(index ? { GIT_INDEX_FILE: index } : {}),
  };
  try {
    const { stdout } = await promisify(execFile)(args[0], args.slice(1), {
      cwd,
      env,
      timeout: args[0] === "/bin/zsh" ? 240000 : 45000,
      maxBuffer: 8000000,
    });
    return stdout.trimEnd();
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string; code?: string };
    if (e.code === "ENOENT") throw Error(`Could not find ${args[0]} or the project folder.`);
    if (args[0] === "gh") {
      let message;
      try {
        message = JSON.parse(e.stdout || "").message;
      } catch {}
      throw Error(message || "Check GitHub CLI authentication and repository permissions.");
    }
    throw Error(
      (e.stderr || e.stdout || "Command failed")
        .trim()
        .slice(-700)
        .replace(/https:\/\/[^/\s]+@/g, "https://"),
    );
  }
}

export async function shipProject(cwd: string, input?: Input, run = command) {
  const root = await run(cwd, ["git", "rev-parse", "--show-toplevel"]);
  if (busy.has(root)) throw Error("This checkout is already shipping.");
  if (input) busy.add(root);
  try {
    const git = (...args: string[]) => run(root, ["git", ...args]);
    const origin = await git("remote", "get-url", "--push", "--all", "origin");
    const repo = origin.match(
      /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?$/i,
    )?.[1];
    if (
      !repo ||
      repo.split("/").some((p) => /^\.+$/.test(p)) ||
      origin !== (await git("remote", "get-url", "--all", "origin"))
    )
      throw Error("Use a single GitHub origin for both fetch and push.");
    const branch = await git("branch", "--show-current");
    if (!branch || (await git("ls-files", "-u")))
      throw Error("Switch to a branch and resolve conflicts first.");
    const gitDir = await git("rev-parse", "--absolute-git-dir");
    for (const marker of ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply"]) {
      if (
        await fs.access(path.join(gitDir, marker)).then(
          () => true,
          () => false,
        )
      )
        throw Error("Finish the current Git operation before shipping.");
    }
    await git("fetch", "--no-tags", "origin", "refs/heads/main:refs/remotes/origin/main");
    const base = await git("rev-parse", "origin/main");
    const head = await git("rev-parse", "HEAD");
    if ((await git("merge-base", base, head)) !== base)
      throw Error("Update this checkout with origin/main and try again.");

    // Snapshot untracked and modified files without staging anything in the user's index.
    async function snapshot() {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-deck-ship-"));
      const temp = (...args: string[]) => run(root, ["git", ...args], path.join(dir, "index"));
      try {
        await temp("read-tree", head);
        await temp("add", "-A");
        return await temp("write-tree");
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    }
    const tree = await snapshot();
    const staged = await git("write-tree");
    if (staged !== tree && staged !== (await git("rev-parse", "HEAD^{tree}")))
      throw Error(
        "This checkout has a partial staging selection. Commit or unstage it before shipping all changes.",
      );
    const files = await git("diff", "--name-status", base, tree);
    const commits = await git("log", "--format=%s", base + ".." + head);
    const checks = ["git diff --check"];
    const pkg = await fs.readFile(path.join(root, "package.json"), "utf8").catch(() => "");
    if (pkg && JSON.parse(pkg).scripts?.test) checks.push("npm test");
    if (
      (await fs.access(path.join(root, "tsconfig.json")).then(
        () => true,
        () => false,
      )) &&
      (await fs.access(path.join(root, "node_modules/.bin/tsc")).then(
        () => true,
        () => false,
      ))
    )
      checks.push("node_modules/.bin/tsc --noEmit");
    const token = createHash("sha256")
      .update(JSON.stringify([root, origin, branch, base, head, tree, checks]))
      .digest("hex");
    const dirty = tree !== (await git("rev-parse", "HEAD^{tree}"));
    const paths = files.split("\n").map((line) => line.split("\t").at(-1));
    const title = (
      dirty
        ? "Update " +
          paths.slice(0, 2).join(", ") +
          (paths.length > 2 ? " and " + (paths.length - 2) + " more files" : "")
        : commits.split("\n")[0]
    ).slice(0, 140);
    const description = [dirty ? title : "", commits].filter(Boolean).join("\n").slice(0, 4000);
    if (!input) return { preview: { repo, root, branch, files, title, description, token, checks } };
    if (!files || input.token !== token) throw Error("The checkout or main changed. Refresh the preview.");
    if (
      !input.title?.trim() ||
      input.title.length > 150 ||
      !input.description?.trim() ||
      input.description.length > 4000
    )
      throw Error("Enter a PR title and description.");
    await git("diff", "--check", base, tree);
    for (const check of checks.slice(1)) {
      await run(root, [
        "/bin/zsh",
        "-lc",
        'if [ -s "$HOME/.nvm/nvm.sh" ]; then . "$HOME/.nvm/nvm.sh"; fi; exec "$@"',
        "deck",
        ...check.split(" "),
      ]);
    }
    if (
      (await snapshot()) !== tree ||
      (await git("write-tree")) !== staged ||
      (await git("rev-parse", "HEAD")) !== head ||
      (await git("branch", "--show-current")) !== branch
    )
      throw Error("The checkout changed during checks. Refresh the preview.");
    if (dirty) {
      await git("add", "-A");
      if ((await git("write-tree")) !== tree) throw Error("Staged files changed. Review the checkout.");
      await git("commit", "-m", input.title.trim());
    }
    const sha = await git("rev-parse", "HEAD");
    if (
      (await git("rev-parse", sha + "^{tree}")) !== tree ||
      (dirty ? (await git("rev-parse", sha + "^")) !== head : sha !== head)
    )
      throw Error("The commit changed. Nothing was pushed.");
    const ref = "ship/deck-" + sha.slice(0, 16);
    const api = async (suffix: string, ...args: string[]) =>
      JSON.parse(
        await run(root, ["gh", "api", "repos/" + repo + suffix, "--hostname", "github.com", ...args]),
      );
    const body = [
      input.description.trim(),
      "## Files\n~~~\n" + files.slice(0, 30000) + "\n~~~",
      "## Checks passed\n- " + checks.join("\n- "),
    ].join("\n\n");
    const existing = await api(
      "/pulls?state=open&base=main&head=" + encodeURIComponent(repo.split("/")[0] + ":" + ref),
    );
    if (!existing.length) await git("push", origin, sha + ":refs/heads/" + ref);
    const pr =
      existing[0] ??
      (await api(
        "/pulls",
        "-f",
        "head=" + ref,
        "-f",
        "base=main",
        "-f",
        "title=" + input.title.trim(),
        "-f",
        "body=" + body,
      ));
    const url = "https://github.com/" + repo + "/pull/" + pr.number;
    if (
      pr.draft ||
      pr.head.sha !== sha ||
      pr.head.ref !== ref ||
      pr.base.ref !== "main" ||
      [pr.head, pr.base].some((side) => side.repo?.full_name?.toLowerCase() !== repo.toLowerCase())
    )
      return { url, message: "The PR changed or is a draft. Review it on GitHub." };
    try {
      const result = await api("/pulls/" + pr.number + "/merge", "-X", "PUT", "-f", "sha=" + sha);
      if (!result.merged) return { url, message: "Merge pending. Check GitHub requirements." };
    } catch (e) {
      return { url, message: (e as Error).message };
    }
    try {
      await git("fetch", "origin", "main");
      if (
        (await git("rev-parse", "HEAD")) !== sha ||
        (await git("branch", "--show-current")) !== branch ||
        (await git("status", "--porcelain"))
      )
        throw Error("Checkout changed");
      await git("merge", "--ff-only", "origin/main");
      return { url, merged: true, message: "Merged into main and updated this checkout." };
    } catch {
      return { url, merged: true, message: "Merged on GitHub. Sync your local checkout separately." };
    }
  } finally {
    if (input) busy.delete(root);
  }
}
export type ShipPreview = NonNullable<Awaited<ReturnType<typeof shipProject>>["preview"]>;
