import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { guard } from "@/lib/server/guard";
import { findSession } from "@/lib/server/state";

async function skills(root: string) {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  return Promise.all(entries.filter(e => !e.name.startsWith(".") && !e.isFile()).map(async e =>
    (await stat(join(root, e.name, "SKILL.md")).catch(() => null))?.isFile() ? e.name : ""
  ));
}

export async function GET(req: Request) {
  const denied = guard(req);
  if (denied) return denied;
  const params = new URL(req.url).searchParams;
  const key = params.get("key");
  const session = key ? await findSession(key) : undefined;
  const agent = session?.agent ?? params.get("agent");
  if (agent !== "claude" && agent !== "codex") return Response.json([]);
  const roots = [homedir()];
  if (session?.cwd) roots.push(session.cwd);
  const lists = await Promise.all(roots.flatMap(root => agent === "claude" ? [
    skills(join(root, ".claude/skills")),
    readdir(join(root, ".claude/commands")).then(files => files.filter(f => f.endsWith(".md")).map(f => f.slice(0,-3))).catch(() => []),
  ] : [skills(join(root, ".agents/skills")), skills(join(root, ".codex/skills"))]));
  return Response.json([...new Set(lists.flat().filter(name => /^[\w.:-]+$/.test(name)))].sort());
}
