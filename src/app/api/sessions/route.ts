import { guard } from "@/lib/server/guard";
import { getScan } from "@/lib/server/state";


export async function GET(req: Request) {
  const denied = guard(req);
  if (denied) return denied;
  const days = Math.min(30, Math.max(1, Number(new URL(req.url).searchParams.get("days")) || 2));
  const result = await getScan(days);
  // Never ship local file paths to the client.
  return Response.json({ ...result, sessions: result.sessions.map(({ transcript, ...s }) => ({ ...s, hasTranscript: !!transcript })) });
}
