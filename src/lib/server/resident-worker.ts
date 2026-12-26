import "server-only";
import { spawn } from "node:child_process";
import path from "node:path";
import { existsSync } from "node:fs";
import { dataDir, needsWorker } from "../../../scripts/residents.mjs";

export async function wakeResidents() {
  if (process.env.DECK_MANAGED_WORKER === "1" ||
    !existsSync(dataDir) || !needsWorker({ reserve: true })) return;
  const script = path.join(process.cwd(), "scripts", "residents.mjs");
  if (!existsSync(script)) throw Error("Missing agent worker script.");
  const args = [script, "worker", "--idle-exit"];
  // Electron's utility process is not the system Node CLI. Use the same
  // login PATH as the desktop mission launcher, including nvm and local CLIs.
  const desktop = !!process.versions.electron;
  const child = spawn(desktop ? "/bin/zsh" : process.execPath,
    desktop ? ["-lic", 'exec node "$@"', "agent-deck", ...args] : args,
    { stdio: "ignore", detached: true });
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("spawn", () => { child.unref(); resolve(); });
  });
}
