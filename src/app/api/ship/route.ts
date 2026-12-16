import { guard } from "@/lib/server/guard";
import { findSession } from "@/lib/server/state";
import { shipProject } from "@/lib/server/ship";

export async function POST(req: Request) {
  const denied = guard(req, { write: true });
  if (denied) return denied;
  try {
    const body = await req.json();
    const session = await findSession(body.key);
    if (!session?.cwd) throw Error("Open a session in a Git repository first.");
    const { cwd, transcript, sessionId, agent } = session;
    if (!transcript || !sessionId) throw Error("This chat has no saved transcript.");
    const result = await shipProject(
      { cwd, transcript, sessionId, agent },
      body.action === "ship" ? body : undefined,
    );
    return Response.json(result);
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 409 });
  }
}
