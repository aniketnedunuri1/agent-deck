import { guard } from "@/lib/server/guard";

// The packaged renderer stays local. The remote server never receives desktop
// capabilities, cookies, local paths, or a caller-selected forwarding address.
async function forward(request: Request) {
  const host = request.headers.get("host");
  const origin = request.headers.get("origin");
  const url = new URL(request.url);
  const route = request.headers.get("x-deck-route");
  const base = process.env.DECK_DESKTOP_ORIGIN;
  if (guard(request,{write:true}) || !base || (origin && origin !== "http://" + host) ||
      !route || !["residents","companions","projects"].includes(route) ||
      (request.method === "GET" && route !== "residents")) {
    return Response.json({error:"Access denied"}, {status:403});
  }
  if (request.method === "POST") {
    const length = Number(request.headers.get("content-length"));
    if (!Number.isSafeInteger(length) || length < 1 || length > 68 * 1024 ** 2 ||
        request.headers.has("transfer-encoding")) return Response.json({error:"Invalid request size"},{status:413});
  }
  const remote = new URL(base);
  if (remote.protocol !== "https:" || !remote.hostname.endsWith(".ts.net") ||
      remote.origin !== base) return Response.json({error:"Invalid private address"}, {status:403});
  const headers = new Headers({"x-agent-deck":"1","content-type":"application/json"});
  const controller = request.headers.get("x-deck-controller");
  if (controller) headers.set("x-deck-controller",controller);
  try {
    const response = await fetch(base + "/api/" + route + url.search, {
      headers, method:request.method, cache:"no-store", redirect:"error",
      body:request.method==="POST" ? await request.arrayBuffer() : undefined,
      signal:AbortSignal.timeout(route==="projects" ? 120000 : 20000),
    });
    if (!response.headers.get("content-type")?.startsWith("application/json")) throw Error();
    return new Response(response.body,{status:response.status,
      headers:{"Content-Type":"application/json","Cache-Control":"no-store"}});
  } catch {
    return Response.json({error:"Cannot reach the shared Deck. Check Tailscale."},{status:503});
  }
}

export const GET = forward;
export const POST = forward;
