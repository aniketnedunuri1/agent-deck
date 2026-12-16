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
    const result = await shipProject(session.cwd, body.action === "ship" ? body : undefined);
    return Response.json(result);
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 409 });
  }
}
