import { cloudPartner } from "@/lib/server/partners";
import { sessionNames, renameSession, validName } from "@/lib/server/session-names";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const session = /^(claude|codex)-[a-f0-9]{12}$/;
const keys = ["Up", "Down", "Left", "Right", "Enter", "Escape", "Tab", "C-c"];

function allowed(req: Request) {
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

async function tmux(...args: string[]) {
  const { stdout } = await run("tmux", ["-L", "agent-deck", "-f", "/dev/null", ...args], {
    timeout: 5000,
    maxBuffer: 2 ** 20,
  });
  return stdout;
}

function reply(data: object, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

function failure(e: unknown) {
  const err = e as { code?: string; stderr?: string };
  return reply(
    {
      error:
        err.code === "ENOENT"
          ? "Install tmux and restart Agent Deck."
          : err.stderr?.trim() || "Terminal unavailable. Check the workspace and agent installation.",
    },
    503,
  );
}

export async function GET(req: Request) {
  if (!allowed(req)) return reply({ error: "Access denied" }, 403);
  const id = new URL(req.url).searchParams.get("id");
  if (id && !session.test(id)) return reply({ error: "Invalid session" }, 400);
  try {
    const raw = await tmux("list-sessions", "-F", "#{session_name} #{session_created}").catch((e) => {
      if (/no server running|error connecting to .*No such file|no sessions/.test(e.stderr)) return "";
      throw e;
    });
    const names = sessionNames();
    const sessions = raw
      .trim()
      .split("\n")
      .map((line) => {
        const [id, timestamp] = line.split(" ");
        return { id, name: names["cloud:" + id]?.name, started: Number(timestamp) * 1000 };
      })
      .filter((s) => session.test(s.id))
      .sort((a, b) => b.started - a.started);
    const output =
      id && sessions.some((s) => s.id === id)
        ? await tmux("capture-pane", "-p", "-S", "-500", "-t", "=" + id + ":")
        : "";
    const workspace = process.env.DECK_WORKSPACE!;
    const partners = await Promise.all((["claude","codex"] as const).map(agent => cloudPartner(workspace, agent).catch(() => undefined)));
    return reply({ sessions, output, workspace: path.basename(workspace), partners });
  } catch (e) {
    return failure(e);
  }
}

export async function POST(req: Request) {
  if (!allowed(req)) return reply({ error: "Access denied" }, 403);
  const { action, agent, id, text, key, name: title } = (await req.json().catch(() => null)) ?? {};
  try {
    if (action === "start" && (agent === "claude" || agent === "codex")) {
      const name = agent + "-" + randomUUID().replaceAll("-", "").slice(0, 12);
      // Multiple arguments make tmux exec the CLI directly, without a shell.
      await tmux(
        "new-session",
        "-d",
        "-s",
        name,
        "-x",
        "48",
        "-y",
        "28",
        "-c",
        path.resolve(process.env.DECK_WORKSPACE!),
        "env",
        agent,
        ...(agent === "codex" ? ["--sandbox", "workspace-write", "--ask-for-approval", "on-request"] : []),
      );
      return reply({ id: name });
    }
    if (typeof id !== "string" || !session.test(id)) return reply({ error: "Invalid session" }, 400);
    const target = "=" + id + ":";
    if (action === "rename") {
      if (!validName(title)) return reply({ error: "Use a single line of up to 120 characters." }, 400);
      await tmux("has-session", "-t", "=" + id);
      renameSession("cloud:" + id, title);
    } else if (action === "end") {
      await tmux("kill-session", "-t", "=" + id);
      try { renameSession("cloud:" + id, ""); } catch { /* Session already ended. */ }
    } else if (action === "key" && keys.includes(key)) await tmux("send-keys", "-t", target, key);
    else if (
      action === "send" &&
      typeof text === "string" &&
      text.trim() &&
      text.length <= 8000 &&
      !/\p{Cc}/u.test(text.replaceAll("\n", ""))
    ) {
      const buffer = randomUUID();
      const paste = run(
        "tmux",
        [
          "-L",
          "agent-deck",
          "load-buffer",
          "-b",
          buffer,
          "-",
          ";",
          "paste-buffer",
          "-p",
          "-d",
          "-b",
          buffer,
          "-t",
          target,
        ],
        { timeout: 5000 },
      );
      paste.child.stdin?.on("error", () => {}).end(text);
      await paste;
      await new Promise((resolve) => setTimeout(resolve, 180));
      await tmux("send-keys", "-t", target, "Enter");
    } else return reply({ error: "Invalid action or message" }, 400);
    return reply({ id });
  } catch (e) {
    return failure(e);
  }
}
