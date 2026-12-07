import { guard } from "@/lib/server/guard";
import { listTerminals } from "@/lib/server/ghostty";
import { getScan } from "@/lib/server/state";

/** Ghostty terminals, flagged with whether a session already claims them (for manual linking). */
export async function GET(req: Request) {
  const denied = guard(req);
  if (denied) return denied;
  const [{ list }, scan] = await Promise.all([listTerminals(), getScan()]);
  const owner = new Map(scan.sessions.filter((s) => s.terminalId).map((s) => [s.terminalId!, s.title]));
  return Response.json({ terminals: list.map((t) => ({ ...t, usedBy: owner.get(t.id) ?? null })) });
}
