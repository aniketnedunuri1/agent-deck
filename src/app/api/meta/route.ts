import os from "node:os";
import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { getLinks } from "@/lib/server/links";
import { guard } from "@/lib/server/guard";
import { osascript, run } from "@/lib/server/sh";
import { getScan } from "@/lib/server/state";
import { AGENTS } from "@/lib/types";


let installed: string[] | undefined;

export async function GET(req: Request) {
  const denied = guard(req);
  if (denied) return denied;
  if (new URL(req.url).searchParams.has("ghostty")) {
    const result = await osascript('return application id "com.mitchellh.ghostty" is running');
    return Response.json({ ghostty: !result.ok ? "no-permission" : result.out === "true" ? "ok" : "not-running" });
  }
  if (!installed) {
    // Interactive login shell so nvm/brew PATH entries are present.
    const bins = AGENTS.map((a) => a.bins[0]).join(" ");
    const out = await run("/bin/zsh", ["-lic", `for c in ${bins}; do command -v $c >/dev/null 2>&1 && echo "@@$c"; done`], { timeout: 15000 });
    installed = AGENTS.filter((a) => out.includes(`@@${a.bins[0]}`)).map((a) => a.id);
  }
  if (new URL(req.url).searchParams.get("tools") === "1") return Response.json({installed, recentDirs:[], home:os.homedir()});
  const scan = await getScan(7, 10000);
  const counts = new Map<string, number>();
  for (const s of scan.sessions) if (s.cwd) counts.set(s.cwd, (counts.get(s.cwd) ?? 0) + 1);
  const recentDirs = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([d]) => d).slice(0, 12);
  // Recent is ranked by frequency. Prefer the last successful Ghostty launch,
  // then the newest local session with a folder that still exists.
  const { lastFolder } = await getLinks();
  const folders = new Set([lastFolder, ...scan.sessions.toSorted((a,b) => b.updatedAt - a.updatedAt).map(s => s.cwd)]);
  let lastDir: string | undefined;
  for (const dir of folders) {
    if (dir && isAbsolute(dir) && await stat(dir).then(s => s.isDirectory()).catch(() => false)) {
      lastDir = dir;
      break;
    }
  }
  return Response.json({ installed, recentDirs, lastDir, home: os.homedir() });
}
