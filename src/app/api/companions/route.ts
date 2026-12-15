import { guard } from "@/lib/server/guard";
import { confirmReward } from "@/lib/server/partners";

export async function POST(req: Request) {
  const denied = guard(req, { write: true });
  if (denied) return denied;
  const { id, kind, ref } = await req.json().catch(() => null) ?? {};
  try {
    if (typeof id === "string" && typeof ref === "string" && await confirmReward(id, kind, ref))
      return Response.json({ ok: true });
    return Response.json({ error: "Choose a companion and enter a unique milestone reference." }, {status: 400});
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST")
      return Response.json({ error: "Already awarded for this reference." }, {status: 409});
    return Response.json({ error: "Could not save this milestone." }, {status: 500});
  }
}
