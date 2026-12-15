import "server-only";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { osascript } from "./sh";
import { agentInfo, type Session } from "../types";
type Store = { launches: Record<string, { terminalId: string }>; pids: Record<string, string> };

export type Terminal = { id: string; name: string; cwd: string };

let cache: { at: number; value: { list: Terminal[]; status: "ok" | "not-running" | "no-permission" } } | undefined;

async function ghosttyRunning() {
  // "is running" checks without launching the app.
  const r = await osascript(`return application id "com.mitchellh.ghostty" is running`);
  return r.out === "true";
}

export function invalidateTerminals() {
  cache = undefined;
}

export async function listTerminals() {
  if (cache && Date.now() - cache.at < 1500) return cache.value;
  let value: NonNullable<typeof cache>["value"];
  if (!(await ghosttyRunning())) {
    value = { list: [], status: "not-running" };
  } else {
    const r = await osascript(`
      set sep to (ASCII character 31)
      tell application "Ghostty"
        set out to ""
        repeat with w in windows
          repeat with t in tabs of w
            repeat with s in terminals of t
              set out to out & (id of s) & sep & (name of s) & sep & (working directory of s) & linefeed
            end repeat
          end repeat
        end repeat
        return out
      end tell`);
    if (!r.ok) value = { list: [], status: "no-permission" };
    else
      value = {
        status: "ok",
        list: r.out
          .split("\n")
          .filter(Boolean)
          .map((l) => {
            const [id, name, cwd] = l.split("\u001f");
            return { id, name: name ?? "", cwd: cwd ?? "" };
          }),
      };
  }
  cache = { at: Date.now(), value };
  return value;
}

/** Strip spinner / status glyphs agents put at the front of the terminal title. */
const norm = (s: string) =>
  s
    .replace(/^[^\p{L}\p{N}~/]+/u, "")
    .trim()
    .toLowerCase();

/**
 * Ghostty doesn't expose a terminal's tty, so match on what the agents write into the
 * title (Claude: the session title, Codex: the thread name), then on working directory.
 */
export function matchTerminals(sessions: Session[], terminals: Terminal[], links: Store) {
  const live = sessions.filter((s) => s.live);
  const taken = new Set<string>();
  const exists = new Map(terminals.map((t) => [t.id, t]));
  const done = new Set<string>();
  // Exact links first: tabs we launched (by env tag) and tabs the user linked by hand.
  for (const s of live) {
    const id = (s.launchId && links.launches[s.launchId]?.terminalId) || (s.pid && links.pids[String(s.pid)]);
    const t = id ? exists.get(id) : undefined;
    if (t && !taken.has(t.id)) {
      s.terminalId = t.id;
      s.terminalName = t.name;
      done.add(s.key);
      taken.add(t.id);
    }
  }
  const score = (s: Session, t: Terminal) => {
    const title = norm(s.title);
    const name = norm(t.name);
    let n = 0;
    if (title.length > 3 && (name === title || name.startsWith(title) || title.startsWith(name.replace(/\s*\|.*$/, ""))))
      n += 10;
    if (s.cwd && t.cwd === s.cwd) n += 2;
    // A fresh session's tab is titled with just the agent's name until it has a topic.
    const a = agentInfo(s.agent);
    if (n === 2 && [a.label.toLowerCase(), ...a.bins].includes(name)) n += 5;
    return n;
  };
  const pairs: { s: Session; t: Terminal; n: number }[] = [];
  for (const s of live.filter((x) => !done.has(x.key))) for (const t of terminals) {
    const n = score(s, t);
    if (n > 0) pairs.push({ s, t, n });
  }
  pairs.sort((a, b) => b.n - a.n);
  for (const { s, t, n } of pairs) {
    if (done.has(s.key) || taken.has(t.id)) continue;
    // A cwd-only match is only trusted when it's unambiguous.
    if (n < 7) {
      const rivals = live.filter((o) => !done.has(o.key) && o.cwd === s.cwd).length;
      const slots = terminals.filter((x) => !taken.has(x.id) && x.cwd === s.cwd).length;
      if (rivals !== 1 || slots !== 1) continue;
    }
    s.terminalId = t.id;
    s.terminalName = t.name;
    done.add(s.key);
    taken.add(t.id);
  }
}

export async function focusTerminal(id: string) {
  return osascript(
    `on run argv
      tell application "Ghostty"
        focus (first terminal whose id is (item 1 of argv))
        activate
      end tell
    end run`,
    [id],
  );
}

/**
 * Paste each image path on its own (Claude Code and Codex turn a pasted image path into an
 * attachment), then the text, then press Enter.
 */
export async function sendText(id: string, text: string, images: string[] = [], submit = true) {
  // Keep large and multiline pastes intact without putting the prompt in process argv.
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-deck-paste-"));
  try {
    const file = path.join(dir, "prompt");
    await fs.writeFile(file, images.length && text ? " " + text : text, { mode: 0o600 });
    return await osascript(
      `on run argv
        set promptText to ""
        if (item 2 of argv) is not "" then set promptText to read (POSIX file (item 2 of argv)) as «class utf8»
        set n to count of argv
        tell application "Ghostty"
          set t to (first terminal whose id is (item 1 of argv))
          repeat with i from 4 to n
            input text (item i of argv) to t
            delay 0.35
          end repeat
          if promptText is not "" then input text promptText to t
          if (item 3 of argv) is "1" then
            delay 0.5
            send key "enter" to t
            send key "enter" action release to t
          end if
        end tell
      end run`,
      [id, text ? file : "", submit ? "1" : "0", ...images],
      8000 + images.length * 350,
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

export async function sendKey(id: string, key: string, modifiers = "") {
  return osascript(
    `on run argv
      tell application "Ghostty"
        set t to (first terminal whose id is (item 1 of argv))
        if (item 3 of argv) is "" then
          send key (item 2 of argv) to t
        else
          send key (item 2 of argv) modifiers (item 3 of argv) to t
        end if
      end tell
    end run`,
    [id, key, modifiers],
  );
}

/**
 * Open a new Ghostty window (or tab) in `cwd` and type `command` into the user's shell.
 * The tab's environment carries AGENT_DECK_LAUNCH=<launchId>, which the agent inherits, so we
 * can tie the agent process to this exact terminal. Returns the new terminal's id.
 * Ghostty isn't brought to the front; Agent Deck stays where you are.
 */
export async function launch(cwd: string, command: string, where: "window" | "tab", launchId: string) {
  return osascript(
    `on run argv
      tell application "Ghostty"
        set cfg to new surface configuration
        set initial working directory of cfg to (item 1 of argv)
        set environment variables of cfg to {"AGENT_DECK_LAUNCH=" & (item 4 of argv)}
        set initial input of cfg to ((item 2 of argv) & linefeed)
        if (item 3 of argv) is "tab" and (count of windows) > 0 then
          set targetWindow to front window
          set previousIds to id of every terminal
          try
            set t to new tab in targetWindow with configuration cfg
          on error number -1708
            -- Ghostty 1.3.1 can create the tab but fail to return its reference.
            -- Recover it without running the agent command a second time.
            repeat 10 times
              set createdIds to {}
              set currentIds to id of every terminal
              repeat with candidateId in currentIds
                if (contents of candidateId) is not in previousIds then set end of createdIds to contents of candidateId
              end repeat
              if (count of createdIds) is 1 then return item 1 of createdIds
              if (count of createdIds) > 1 then return ""
              delay 0.05
            end repeat
            error "Ghostty could not open a tab." number -1708
          end try
          return id of focused terminal of t
        end if
        set w to new window with configuration cfg
        return id of focused terminal of selected tab of w
      end tell
    end run`,
    [cwd, command, where, launchId],
  );
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
};

async function waitForExit(pid: number, ms: number) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100)))
    if (!alive(pid)) return true;
  return !alive(pid);
}

/** Signal the agent's whole process group (it leads its own job), so MCP servers and tool
 *  subprocesses it started don't linger in the tab. */
function signalAgent(pid: number, sig: NodeJS.Signals) {
  try {
    process.kill(-pid, sig);
    return;
  } catch {}
  try {
    process.kill(pid, sig);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}

/**
 * End the agent, then let its shell exit so the tab closes itself. Closing a tab over
 * AppleScript makes Ghostty ask "Close Tab?" unless shell integration reports an idle prompt,
 * but a shell that exits on its own closes its tab without asking. The caller already
 * confirmed in Agent Deck.
 */
export async function endAgentAndClose(pid: number | undefined, terminalId: string | undefined) {
  if (pid && alive(pid)) {
    signalAgent(pid, "SIGTERM");
    if (!(await waitForExit(pid, 3000))) {
      signalAgent(pid, "SIGKILL");
      if (!(await waitForExit(pid, 2000))) throw new Error("The agent didn’t exit. Try again.");
    }
    // Let the shell get back to its prompt before typing into it.
    await new Promise((r) => setTimeout(r, 400));
  }
  if (!terminalId) return { ok: true, out: "", err: "" };
  await sendKey(terminalId, "c", "control"); // clear anything half-typed at the prompt
  await sendText(terminalId, "exit");
  for (let i = 0; i < 15; i++) {
    await new Promise((r) => setTimeout(r, 100));
    invalidateTerminals();
    const { list } = await listTerminals();
    if (!list.some((t) => t.id === terminalId)) return { ok: true, out: "", err: "" };
  }
  // The shell didn't exit (e.g. it has background jobs): fall back to closing the tab.
  const result = await osascript(
    `on run argv
      tell application "Ghostty" to close (first terminal whose id is (item 1 of argv))
    end run`,
    [terminalId],
  );
  invalidateTerminals();
  return result;
}
