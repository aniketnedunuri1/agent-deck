import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { guard } from "@/lib/server/guard";

async function inbox(args: string[]) {
  const script = join(homedir(), ".agents/skills/workflow-review/scripts/review.py");
  if (!existsSync(script) && args[0] === "read") {
    return Response.json({ installed: false, items: [], scanned: null, partial: false });
  }
  const python = ["/usr/local/bin/python3", "/opt/homebrew/bin/python3", "/usr/bin/python3"].find(p => existsSync(p));
  if (!python) throw Error("Python 3 unavailable");
  const { stdout } = await promisify(execFile)(python, ["-IB", script, ...args], {
    timeout: 5000, maxBuffer: 32768,
  });
  return Response.json(JSON.parse(stdout), { headers: { "Cache-Control": "no-store" } });
}

export async function GET(req: Request) {
  const denied = guard(req);
  if (denied) return denied;
  try {
    return await inbox(["read"]);
  } catch {
    return Response.json({ error: "Local workflow review is unavailable." }, { status: 503 });
  }
}

export async function POST(req: Request) {
  const denied = guard(req, { write: true });
  if (denied) return denied;
  try {
    const { action, id, token } = await req.json();
    if (!["approve", "dismiss"].includes(action) || typeof id !== "string" ||
        !/^[a-z]{1,32}$/.test(id) || typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token))
      return new Response(null, { status: 400 });
    return await inbox([action, id, token]);
  } catch {
    return Response.json({ error: "Couldn’t save this decision. Refresh the review before trying again." }, { status: 409 });
  }
}
