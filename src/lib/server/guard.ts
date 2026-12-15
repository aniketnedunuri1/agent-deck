import "server-only";

/** Only answer requests made to this machine's loopback address (blocks DNS-rebinding). */
export function guard(req: Request, { write = false } = {}) {
  if (process.env.DECK_WORKSPACE) return new Response("Desktop API disabled", { status: 403 });
  const host = (req.headers.get("host") ?? "").replace(/:\d+$/, "");
  if (!["localhost", "127.0.0.1", "[::1]"].includes(host)) return new Response("Forbidden", { status: 403 });
  // A custom header forces a CORS preflight, so other websites can't trigger actions.
  if (write && req.headers.get("x-agent-deck") !== "1") return new Response("Forbidden", { status: 403 });
  return null;
}
