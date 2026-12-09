import path from "node:path";
import { codexChildTranscript } from "@/lib/server/agents";
import { claudeGraph } from "@/lib/server/claude-graph";
import { guard } from "@/lib/server/guard";
import { findSession } from "@/lib/server/state";
import { readTranscript } from "@/lib/server/transcript";


export async function GET(req: Request) {
  const denied = guard(req);
  if (denied) return denied;
  const key = new URL(req.url).searchParams.get("key") ?? "";
  const session = await findSession(key);
  if (!session) return Response.json({ error: "Session not found" }, { status: 404 });
  if (new URL(req.url).searchParams.get("view") === "graph") {
    const nodes = session.agent === "claude" ? await claudeGraph(session) : session.subagents ?? [];
    return Response.json({ nodes });
  }
  const child = new URL(req.url).searchParams.get("child");
  if (child) {
    let file: string | undefined;
    if (session.agent === "codex" && session.subagents?.some(node => node.id === child)) {
      file = codexChildTranscript(child);
    } else if (session.agent === "claude" && session.transcript && /^[\w-]+$/.test(child)) {
      const base = path.parse(session.transcript);
      file = path.join(base.dir, base.name, "subagents", `agent-${child}.jsonl`);
    }
    if (!file) return Response.json({ error: "Trace unavailable" }, { status: 404 });
    try {
      return Response.json({ items: await readTranscript(session.agent, file, true) });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return Response.json({ error: "Trace unavailable" }, { status: 404 });
    }
  }
  const items = session.transcript ? await readTranscript(session.agent, session.transcript) : [];
  return Response.json({ items });
}
