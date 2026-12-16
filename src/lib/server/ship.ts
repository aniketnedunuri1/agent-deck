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

type Chat = { cwd: string; transcript: string; sessionId: string; agent: string };
type Edit = { file: string; before?: string; after: string; replaceAll?: boolean };

// Only successful file tools count. Paths mentioned in prompts, shell commands and
// tool output are not evidence that this chat wrote a file.
async function chatEdits(chat: Chat) {
  const edits: Edit[] = [];
  let identified = chat.agent === "claude";
  const pending = new Map<string, Edit[]>();
  const file = await fs.open(chat.transcript);
  try {
    for await (const line of file.readLines()) {
      if (!line.trim()) continue;
      const entry = JSON.parse(line);
      if (chat.agent === "claude" && entry.sessionId === chat.sessionId && !entry.isSidechain) {
        for (const block of Array.isArray(entry.message?.content) ? entry.message.content : []) {
          const input = block.input;
          if (entry.type === "assistant" && block.type === "tool_use" && input?.file_path) {
            if (block.name === "Write")
              pending.set(block.id, [{ file: input.file_path, after: input.content }]);
            if (block.name === "Edit")
              pending.set(block.id, [
                {
                  file: input.file_path,
                  before: input.old_string,
                  after: input.new_string,
                  replaceAll: input.replace_all,
                },
              ]);
          } else if (entry.type === "user" && block.type === "tool_result" && !block.is_error) {
            edits.push(...(pending.get(block.tool_use_id) ?? []));
            pending.delete(block.tool_use_id);
          }
        }
      }
      if (chat.agent !== "codex") continue;
      const p = entry.payload;
      if (
        entry.type === "session_meta" &&
        (p.id !== chat.sessionId || path.resolve(p.cwd) !== path.resolve(chat.cwd))
      )
        throw Error("The transcript does not match this chat.");
      if (entry.type === "session_meta") identified = true;
      if (!identified || entry.type !== "response_item" || !p?.call_id) continue;
      if (p.type === "custom_tool_call" || p.type === "function_call") {
        let patch = "";
        if (p.name === "apply_patch") patch = p.input ?? JSON.parse(p.arguments).input;
        if (p.name === "exec") {
          // Decode a literal tools.apply_patch call without evaluating transcript code.
          const literal = p.input
            ?.trim()
            .match(/^(?:text\()?await tools\.apply_patch\(`((?:\\[\s\S]|[^`\\])*)`\)\)?;?$/)?.[1];
          if (literal && !literal.includes("${"))
            patch = literal.replace(/\\([\\`nt])/g, (_: string, c: string) =>
              c === "n" ? "\n" : c === "t" ? "\t" : c,
            );
        }
        if (patch) pending.set(p.call_id, patchEdits(patch));
      } else if (p.type === "custom_tool_call_output" || p.type === "function_call_output") {
        const output =
          typeof p.output === "string" ? p.output : p.output?.map((b: { text: string }) => b.text).join("\n");
        if (/Success\. Updated the following files|^Script completed[\s\S]*\n\{\}\s*$/.test(output))
          edits.push(...(pending.get(p.call_id) ?? []));
        pending.delete(p.call_id);
      }
    }
  } finally {
    await file.close();
  }
  if (!identified) throw Error("Missing chat identity in transcript.");
  return edits;
}

function patchEdits(patch: string) {
  const edits: Edit[] = [];
  for (const match of patch.matchAll(/^\*\*\* (Add|Update) File: (.+)\n([\s\S]*?)(?=^\*\*\* )/gm)) {
    const [, kind, file, body] = match;
    if (kind === "Add") {
      edits.push({ file, after: body.replace(/^\+/gm, "") });
      continue;
    }
    for (const chunk of body.split(/^@@.*\n/gm).filter(Boolean)) {
      const lines = chunk.replace(/\n$/, "").split("\n");
      const side = (skip: string) =>
        lines
          .filter((l) => !l.startsWith(skip))
          .map((l) => l.slice(1))
          .join("\n");
      edits.push({ file, before: side("+"), after: side("-") });
    }
  }
  return edits;
}

export async function shipProject(chat: Chat, input?: Input, run = command) {
  const { cwd } = chat;
  if (!chat.transcript || !chat.sessionId || !["codex", "claude"].includes(chat.agent))
    throw Error("Shipping requires a Codex or Claude chat with a saved transcript.");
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

    // Reconstruct each file from main. A path match alone could leak another
    // session's hunks, staged content, or changes from local commits.
    async function snapshot() {
      const groups = new Map<string, Edit[]>();
      for (const edit of await chatEdits(chat)) {
        const name = path.relative(root, path.resolve(cwd, edit.file));
        if (!name || name.startsWith("../") || name === ".." || /[\0\r\n]/.test(name)) continue;
        if (!groups.has(name)) groups.set(name, []);
        groups.get(name)!.push(edit);
      }
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-deck-ship-"));
      const temp = (...args: string[]) => run(root, ["git", ...args], path.join(dir, "index"));
      const paths: string[] = [];
      let skipped = 0;
      try {
        await temp("read-tree", base);
        for (const [name, edits] of groups) {
          const full = path.join(root, name);
          if ((await fs.realpath(full).catch(() => "")) !== full || !(await fs.stat(full)).isFile()) {
            skipped++;
            continue;
          }
          const old = await git("--literal-pathspecs", "ls-tree", base, "--", name);
          if (old && !/^100(644|755) blob /.test(old)) continue;
          if (
            !old &&
            !(await temp("--literal-pathspecs", "ls-files", "--others", "--exclude-standard", "--", name))
          )
            continue;
          let expected = old
            ? (
                await promisify(execFile)("git", ["cat-file", "blob", old.split(/\s+/)[2]], {
                  cwd: root,
                  maxBuffer: 8000000,
                })
              ).stdout
            : "";
          const actual = await fs.readFile(full, "utf8");
          if (actual === expected) continue;
          for (const edit of edits) {
            if (edit.before === undefined) expected = edit.after;
            else if (edit.before && (edit.replaceAll || expected.split(edit.before).length === 2))
              expected = expected.replaceAll(edit.before, () => edit.after);
          }
          if (expected !== actual || actual.includes("\0") || actual.includes("\uFFFD")) {
            skipped++;
            continue;
          }
          await temp("--literal-pathspecs", "add", "--", name);
          const staged = await temp("--literal-pathspecs", "ls-files", "-s", "--", name);
          const hash = createHash(base.length === 40 ? "sha1" : "sha256")
            .update("blob " + Buffer.byteLength(expected) + "\0")
            .update(expected)
            .digest("hex");
          if (!staged.startsWith((old.slice(0, 6) || "100644") + " " + hash + " "))
            throw Error("File content or mode changed. Refresh the preview.");
          paths.push(name);
        }
        return { tree: await temp("write-tree"), paths, skipped };
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    }
    const { tree, paths, skipped } = await snapshot();
    const files = await git("diff", "--name-status", base, tree);
    const checks = ["git diff --check"];
    const manifests = (
      await git("ls-tree", "--name-only", tree, "--", "package.json", "tsconfig.json")
    ).split("\n");
    if (
      manifests.includes("package.json") &&
      JSON.parse(await git("show", tree + ":package.json")).scripts?.test
    )
      checks.push("npm test");
    if (
      manifests.includes("tsconfig.json") &&
      (await fs.stat(path.join(root, "node_modules/.bin/tsc")).catch(() => false))
    )
      checks.push("node_modules/.bin/tsc --noEmit");
    const token = createHash("sha256")
      .update(JSON.stringify([chat.sessionId, root, origin, branch, base, head, tree, checks]))
      .digest("hex");
    const title = (
      "Update " +
      paths.slice(0, 2).join(", ") +
      (paths.length > 2 ? " and " + (paths.length - 2) + " more files" : "")
    ).slice(0, 140);
    const description = title;
    if (!input) return { preview: { repo, root, branch, files, title, description, token, checks, skipped } };
    if (!files || input.token !== token) throw Error("The checkout or main changed. Refresh the preview.");
    if (
      !input.title?.trim() ||
      input.title.length > 150 ||
      !input.description?.trim() ||
      input.description.length > 4000
    )
      throw Error("Enter a PR title and description.");
    await git("diff", "--check", base, tree);
    if (checks.length > 1) {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "deck-checks-"));
      try {
        const checkout = path.join(dir, "checkout");
        await fs.mkdir(checkout);
        const index = path.join(dir, "index");
        await run(root, ["git", "read-tree", tree], index);
        await run(root, ["git", "checkout-index", "--all", "--prefix=" + checkout + "/"], index);
        if (await fs.stat(path.join(root, "node_modules")).catch(() => false))
          await fs.symlink(path.join(root, "node_modules"), path.join(checkout, "node_modules"));
        for (const check of checks.slice(1)) {
          await run(checkout, [
            "/bin/zsh",
            "-lc",
            'if [ -s "$HOME/.nvm/nvm.sh" ]; then . "$HOME/.nvm/nvm.sh"; fi; exec "$@"',
            "deck",
            ...check.split(" "),
          ]);
        }
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    }
    if (
      (await snapshot()).tree !== tree ||
      (await git("rev-parse", "HEAD")) !== head ||
      (await git("branch", "--show-current")) !== branch
    )
      throw Error("The checkout changed during checks. Refresh the preview.");
    const ref = "ship/deck-" + token.slice(0, 16);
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
    const sha =
      existing[0]?.head.sha ?? (await git("commit-tree", tree, "-p", base, "-m", input.title.trim()));
    if (
      !/^[a-f0-9]{40,64}$/.test(sha) ||
      (await git("rev-parse", sha + "^{tree}")) !== tree ||
      (await git("rev-list", "--parents", "-1", sha)) !== sha + " " + base
    )
      throw Error("The PR no longer matches this chat.");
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
        head !== base ||
        branch !== "main" ||
        (await git("rev-parse", "HEAD")) !== head ||
        (await git("branch", "--show-current")) !== branch ||
        (await git("write-tree")) !== (await git("rev-parse", "HEAD^{tree}")) ||
        (await git("rev-parse", "origin/main^{tree}")) !== tree ||
        (await snapshot()).tree !== tree
      )
        throw Error("Checkout changed");
      // Advance main without writing any working files.
      await git("update-ref", "refs/heads/main", "refs/remotes/origin/main", head);
      await git("--literal-pathspecs", "reset", "HEAD", "--", ...paths);
      return { url, merged: true, message: "Merged into main and updated this checkout." };
    } catch {
      return { url, merged: true, message: "Merged on GitHub. Sync your local checkout separately." };
    }
  } finally {
    if (input) busy.delete(root);
  }
}
export type ShipPreview = NonNullable<Awaited<ReturnType<typeof shipProject>>["preview"]>;
