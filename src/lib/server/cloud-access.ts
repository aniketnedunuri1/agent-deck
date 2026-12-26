export function cloudAllowed(req: Request) {
  if (!process.env.DECK_WORKSPACE || req.headers.get("x-agent-deck") !== "1") return false;
  const host = req.headers.get("host") ?? "";
  const origin = req.headers.get("origin");
  const login = process.env.DECK_LOGIN;
  if (login && process.env.DECK_HOST) {
    return (
      req.headers.get("tailscale-user-login") === login &&
      (!origin || origin === "https://" + process.env.DECK_HOST)
    );
  }
  return (
    !login &&
    process.env.DECK_PREVIEW === "1" &&
    !process.env.DECK_HOST &&
    /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) &&
    !req.headers.has("tailscale-user-login") &&
    (!origin || origin === "http://" + host)
  );
}
