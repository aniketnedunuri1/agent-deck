import { guard } from "@/lib/server/guard";
import { findSession } from "@/lib/server/state";
import { readTranscript } from "@/lib/server/transcript";


export async function GET(req: Request) {
  const denied = guard(req);
  if (denied) return denied;
  const key = new URL(req.url).searchParams.get("key") ?? "";
  const session = await findSession(key);
  if (!session) return Response.json({ error: "Session not found" }, { status: 404 });
  const items = session.transcript ? await readTranscript(session.agent, session.transcript) : [];
  return Response.json({ items });
}
