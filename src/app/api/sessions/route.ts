import { guard } from "@/lib/server/guard";
import { syncPartners } from "@/lib/server/partners";
import { getScan } from "@/lib/server/state";


export async function GET(req: Request) {
  const denied = guard(req);
  if (denied) return denied;
  const days = Math.min(30, Math.max(1, Number(new URL(req.url).searchParams.get("days")) || 2));
  const result = await getScan(days);
  const party = await syncPartners(result.sessions).catch(() => null);
  return Response.json({
    ...result,
    dex: party?.dex,
    sessions: result.sessions.map(({transcript, ...s}) => ({
      ...s, hasTranscript: !!transcript, ...party?.links.get(s.key),
    })),
  });
}
