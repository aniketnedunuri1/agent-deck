import { promises as fs } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import os from "node:os";
import path from "node:path";
import { renameSession, validName } from "@/lib/server/session-names";
import { deleteChat } from "@/lib/server/delete-chat";
import { guard } from "@/lib/server/guard";
import { osascript } from "@/lib/server/sh";
import { isUpload } from "@/lib/server/uploads";
import { randomUUID } from "node:crypto";
import { endAgentAndClose, focusTerminal, invalidateTerminals, launch, listTerminals, sendKey, sendText } from "@/lib/server/ghostty";
import { linkPid, rememberLaunch } from "@/lib/server/links";
import { sameTarget } from "@/lib/server/session-routing";
import { findSession, getScan, invalidateScan } from "@/lib/server/state";
import { AGENTS, type AgentId } from "@/lib/types";


const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const PROMPT_ARG: Partial<Record<AgentId, (p: string) => string>> = {
  claude: (p) => q(p),
  codex: (p) => q(p),
  gemini: (p) => `-i ${q(p)}`,
};

const fail = (error: string, status = 400) => Response.json({ ok: false, error }, { status });

/** Open a tagged Ghostty tab running `command`, and remember which terminal it is. */
async function startInGhostty(cwd: string, command: string, where: unknown) {
  const launchId = randomUUID();
  const r = await launch(cwd, command, where === "window" ? "window" : "tab", launchId);
  if (!r.ok) return fail(r.err || "Ghostty didn't respond", 500);
  if (r.out) await rememberLaunch(launchId, r.out);
  invalidateTerminals();
  return Response.json({ ok: true, launchId });
}

export async function POST(req: Request) {
  const denied = guard(req, { write: true });
  if (denied) return denied;
  const body = await req.json().catch(() => ({}));

  if (body.action === "launch") {
    const agent = AGENTS.find((a) => a.id === body.agent);
    if (!agent) return fail("Unknown agent");
    const cwd = path.resolve(String(body.cwd || os.homedir()).replace(/^~(?=$|\/)/, os.homedir()));
    const st = await fs.stat(cwd).catch(() => null);
    if (!st?.isDirectory()) return fail(`Folder not found: ${cwd}`);
    const prompt = String(body.prompt ?? "").trim();
    const arg = prompt && PROMPT_ARG[agent.id] ? " " + PROMPT_ARG[agent.id]!(prompt) : "";
    return startInGhostty(cwd, agent.launch + arg, body.where);
  }

  if (body.action === "pick-folder") {
    let start = path.resolve(String(body.start || "~").replace(/^~(?=$|\/)/, os.homedir()));
    if (!(await fs.stat(start).catch(() => null))?.isDirectory()) start = os.homedir();
    const r = await osascript(
      `on run argv
        tell application "System Events" to activate
        try
          return POSIX path of (choose folder with prompt "Choose a folder for the new session" default location (POSIX file (item 1 of argv)))
        on error number -128
          return ""
        end try
      end run`,
      [start],
    );
    return r.ok ? Response.json({ ok: true, path: r.out || null }) : fail(r.err || "Couldn't open the folder picker", 500);
  }

  if (body.action === "delete") {
    try {
      await deleteChat(body);
      try { renameSession(body.key, ""); } catch { /* Chat already deleted. */ }
      return Response.json({ ok: true });
    } catch (error) {
      return fail(error instanceof Error ? error.message : "Couldn’t delete the chat", 409);
    }
  }

  if (body.action === "close") {
    invalidateTerminals();
    const { sessions } = await getScan(2, 0);
    const selected = sessions.find((s) => s.key === body.key);
    if (!selected?.live || selected.status !== "waiting" || !selected.pid ||
        selected.terminalId !== body.terminalId || selected.pid !== body.pid) {
      return fail("The session changed. Select the waiting session again.", 409);
    }
    let result;
    try {
      result = await endAgentAndClose(selected.pid, selected.terminalId);
    } catch (error) {
      return fail(error instanceof Error ? error.message : "Couldn't end this agent", 500);
    }
    invalidateScan();
    return result.ok ? Response.json({ ok: true }) : fail(result.err || "Couldn't close the terminal", 500);
  }

  if (body.action === "resume") invalidateScan();
  const routed = ["send", "interrupt", "focus", "link"].includes(body.action);
  if (routed) invalidateTerminals();
  const session = routed
    ? (await getScan(2, 0)).sessions.find(s => s.key === body.key)
    : await findSession(String(body.key ?? ""));
  if (routed && body.action !== "link" && (!session || !sameTarget(session, body)))
    return fail("The session or terminal changed. Reopen the chat and check the tab.", 409);
  if (!session) return fail("Session not found", 404);

  if (body.action === "rename") {
    if (!validName(body.name)) return fail("Use a single line of up to 120 characters.");
    try {
      renameSession(session.key, body.name, session.sessionId ? undefined : session.startedAt);
      return Response.json({ ok: true });
    } catch {
      return fail("Couldn’t save the session name.", 500);
    }
  }

  if (body.action === "preview-file") {
    try {
      const raw = String(body.target ?? "");
      if (!raw || raw.startsWith("//")) return fail("Invalid local file link");
      const target = raw.startsWith("file:///") ? fileURLToPath(raw) : decodeURIComponent(raw);
      const local = target.replace(/^~(?=\/)/, os.homedir());
      if (!path.isAbsolute(local) && !session.cwd) return fail("Session folder unavailable");
      let file = path.resolve(session.cwd || "/", local);
      if (!(await fs.stat(/* turbopackIgnore: true */ file).catch(() => null))) file = file.replace(/(?::\d+(?::\d+)?|#L\d+(?:-L\d+)?)$/, "");
      if (!(await fs.stat(/* turbopackIgnore: true */ file).catch(() => null))?.isFile()) return fail("File not found", 404);
      const child = spawn("/usr/bin/qlmanage", ["-p", file], { stdio: "ignore" });
      await new Promise<void>((resolve, reject) => child.once("error", reject).once("spawn", resolve));
      child.unref();
      return Response.json({ ok: true });
    } catch {
      return fail("Couldn’t preview this file");
    }
  }

  if (body.action === "resume") {
    const agent = AGENTS.find((a) => a.id === session.agent)!;
    if (!agent.resume || !session.sessionId) return fail("This agent can't resume sessions");
    if (session.live) return fail("This chat is already open. Send again once it reconnects.", 409);
    if (!/^[a-zA-Z0-9_-]+$/.test(session.sessionId)) return fail("Invalid session ID");
    const prompt = String(body.prompt ?? "");
    const folder = session.cwd && (await fs.stat(session.cwd).catch(() => null))?.isDirectory();
    if (prompt && !folder) return fail("The original project folder is unavailable. Your draft was kept.");
    const command = agent.resume(session.sessionId) + (prompt ? " -- " + q(prompt) : "");
    return startInGhostty(folder ? session.cwd! : os.homedir(), command, body.where);
  }

  if (body.action === "link") {
    if (!session.live || !session.pid) return fail("Only running sessions can be linked");
    const terminalId = String(body.terminalId ?? "");
    const { list } = await listTerminals();
    if (!list.some((t) => t.id === terminalId)) return fail("That Ghostty tab no longer exists");
    const scan = await getScan();
    if (scan.sessions.some(s => s.key !== session.key && s.terminalId === terminalId))
      return fail("That tab is already linked to another session.", 409);
    await linkPid(session.pid, session.startedAt, terminalId, scan.sessions.filter((x) => x.pid).map((x) => x.pid!));
    invalidateScan();
    return Response.json({ ok: true });
  }

  if (!session.terminalId) return fail("Couldn't find this session's Ghostty terminal");
  let r;
  if (body.action === "focus") r = await focusTerminal(session.terminalId);
  else if (body.action === "send") {
    const text = String(body.text ?? "");
    const images: string[] = Array.isArray(body.images) ? body.images.map(String) : [];
    for (const p of images) if (!(await isUpload(p))) return fail("Unknown image attachment");
    if (!text.trim() && !images.length) return fail("Message is empty");
    r = await sendText(session.terminalId, text, images, true, session.agent);
  } else if (body.action === "interrupt") r = await sendKey(session.terminalId, "escape");
  else return fail("Unknown action");
  return r.ok ? Response.json({ ok: true }) : fail(r.err || "Ghostty didn't respond", 500);
}
