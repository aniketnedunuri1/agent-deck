import "server-only";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { GraphAgent, Session } from "../types";

export async function claudeGraph(session: Session): Promise<GraphAgent[]> {
  if (!session.transcript) return [];
  const base = path.parse(session.transcript);
  const dir = path.join(base.dir, base.name, "subagents");
  const names = await fs.readdir(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const ids = new Set(names.flatMap(name => {
    const match = /^agent-([\w-]+)(?:\.meta\.json|\.jsonl)$/.exec(name);
    return match ? [match[1]] : [];
  }));
  return Promise.all([...ids].map(async (id): Promise<GraphAgent> => {
    const meta = await fs.readFile(path.join(dir, `agent-${id}.meta.json`), "utf8")
      .then(JSON.parse).catch(() => null);
    const parent = meta?.parentAgentId;
    return {
      id, parent: typeof parent === "string" && ids.has(parent) ? parent
        : meta?.spawnDepth > 1 ? null : session.sessionId ?? session.key,
      name: typeof meta?.agentType === "string" ? meta.agentType : `Agent ${id.slice(0, 8)}`,
      detail: typeof meta?.description === "string" ? meta.description : undefined,
      status: meta?.finished === true ? "completed" : meta?.finished === false && session.live ? "running" : "unknown",
    };
  }));
}
