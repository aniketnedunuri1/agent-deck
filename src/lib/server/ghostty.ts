import "server-only";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { osascript } from "./sh";
import type { AgentId } from "../types";
export { matchTerminals } from "./session-routing";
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
export async function sendText(id: string, text: string, images: string[] = [], submit = true, agent?: AgentId) {
  // Ctrl-X then c focuses Codex’s composer without closing previews or interrupting work.
  // Ghostty can drop printable letters sent with AppleScript’s send key.
  const focusComposer = agent === "codex" ? `
          if not (perform action "text:\\\\x18c" on t) then error "Couldn’t focus the Codex prompt."
          delay 0.1` : "";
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
          set t to (first terminal whose id is (item 1 of argv))${focusComposer}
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
