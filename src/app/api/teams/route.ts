import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { guard } from "@/lib/server/guard";
import { reviewModes, teamAgents, runningTeam, type TeamTask } from "@/lib/teams";

import { previewUrl, resolveMode } from "../../../../scripts/qa-plan.mjs";

const root = path.join(os.homedir(), "Library", "Application Support", "Agent Deck", "teams-v1");
const validId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const fail = (error: string, status = 400) => Response.json({error}, {status});
const reply = (data: object) => Response.json(data, {headers: {"Cache-Control":"no-store"}});

async function readTask(id: string): Promise<TeamTask | undefined> {
  if (!validId.test(id)) return;
  const dir = path.join(root, id);
  const file = path.join(dir, "task.json");
  const raw = await fs.readFile(file, "utf8").catch(() => null);
  if (!raw) return;
  const task: TeamTask = JSON.parse(raw);
  if (runningTeam(task)) {
    if (Date.now() - (await fs.stat(file)).mtimeMs > 90000) {
      task.status = "failed";
      task.error = "Worker stopped reporting. Check the folder before retrying.";
    } else if (await fs.stat(path.join(dir, "stop")).catch(() => null)) task.status = "stopping";
  }
  if (task.status === "ready" && await fs.stat(path.join(dir,"approved")).catch(()=>null)) task.status = "approved";
  if (task.status === "ready" && await fs.stat(path.join(dir,"revised")).catch(()=>null)) task.status = "revised";
  return task;
}

export async function GET(req: Request) {
  const denied = guard(req, {write:true});
  if (denied) return denied;
  const id = new URL(req.url).searchParams.get("id");
  if (id) {
    const task = await readTask(id);
    const shot = new URL(req.url).searchParams.get("shot");
    if (shot && task) {
      if (!/^(first-)?(desktop|mobile)\.png$/.test(shot) ||
          ![...task.checks ?? [], ...task.firstPass?.checks ?? []].some(c=>c.screenshot === shot))
        return fail("Screenshot not found",404);
      const png = await fs.readFile(path.join(root,id,shot)).catch(()=>null);
      if (!png) return fail("Screenshot not found",404);
      return new Response(png, {headers:{"Content-Type":"image/png","Cache-Control":"no-store"}});
    }
    return task ? reply({task}) : fail("Task not found", 404);
  }
  const names = await fs.readdir(root).catch((e) => {
    if (e.code === "ENOENT") return [];
    throw e;
  });
  const tasks = [];
  for (const name of names) {
    const t = await readTask(name);
    if (t) tasks.push({...t, prompt:t.prompt.slice(0,180), feedback:undefined, checks:undefined, testFiles:undefined, firstPass:undefined, preview:undefined, build:undefined, review:undefined, error:undefined});
  }
  return reply({tasks:tasks.sort((a,b) => b.created-a.created)});
}

export async function POST(req: Request) {
  const denied = guard(req, { write:true });
  if (denied) return denied;
  const body = await req.json().catch(() => null);
  if (!body) return fail("Missing task");
  let previous: TeamTask | undefined;
  if (body.action !== "start") {
    previous = typeof body.id === "string" ? await readTask(body.id) : undefined;
    if (!previous) return fail("Task not found", 404);
    const dir = path.join(root, previous.id);
    if (body.action === "stop" && runningTeam(previous)) {
      await fs.writeFile(path.join(dir,"stop"), "");
      return reply({ok:true});
    }
    if (body.action === "approve" && previous.status === "ready") {
      await fs.writeFile(path.join(dir,"approved"), "");
      return reply({ok:true});
    }
    if (body.action === "revise" && previous.status === "ready") {
      if (typeof body.feedback !== "string" || !body.feedback.trim() || body.feedback.length > 32000)
        return fail("Enter the requested changes in up to 32,000 characters.");
    } else if (body.action !== "retry" || !["failed","cancelled"].includes(previous.status) || !previous.build)
      return fail("This action is unavailable for the current stage.",409);
  }
  const {cwd, prompt, builder, reviewer} = previous ?? body;
  if (!teamAgents.includes(builder) || !teamAgents.includes(reviewer)) return fail("Choose Codex or Claude Code for each role.");
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 32000) return fail("Enter a task of up to 32,000 characters.");
  if (typeof cwd !== "string") return fail("Select a project folder.");
  const mode = previous ? previous.mode ?? "code" : body.mode ?? "auto";
  if (typeof mode !== "string" || !Object.hasOwn(reviewModes,mode)) return fail("Choose a verification mode.");
  const resolvedMode = resolveMode(mode, prompt);
  const preview = previous ? previous.preview : body.preview;
  if (preview && (typeof preview !== "string" || !previewUrl(preview))) return fail("Use a localhost preview URL.");
  const folder = cwd.trim().replace(/^~(?=$|\/)/, os.homedir());
  if (!path.isAbsolute(folder) || !(await fs.stat(folder).catch(()=>null))?.isDirectory()) return fail("Choose an existing project folder.");
  const worker = path.join(process.cwd(), "scripts", "team-worker.mjs");
  if (!await fs.stat(worker).catch(()=>null)) return fail("The team worker is missing from this installation.",500);
  const id = randomUUID();
  const dir = path.join(root, id);
  await fs.mkdir(dir, {recursive:true,mode:0o700});
  const task: TeamTask = {id,cwd:folder,prompt:prompt.trim(),builder,reviewer,created:Date.now(),updated:Date.now(),status:"queued",
    mode:mode as TeamTask["mode"], resolvedMode, preview:preview || undefined,
    autoFix:body.action === "start" && body.autoFix === true,
    testFiles:body.action === "retry" ? previous?.testFiles : undefined,
    build:body.action === "retry" ? previous?.build : undefined,
    feedback:body.action === "revise" ? body.feedback.trim() : previous?.feedback};
  const file = path.join(dir, "task.json");
  await fs.writeFile(file,JSON.stringify(task),{mode:0o600});
  // Get the user's CLI PATH just like the installed-agent scan. Never interpolate user input into a shell.
  const child = spawn("/bin/zsh", ["-lic", 'exec node "$1" "$2"', "agent-deck", worker, dir], {detached:true,stdio:"ignore"});
  const failed = async () => {
    const latest = await readTask(id);
    if (latest && runningTeam(latest)) {
      latest.status = "failed";
      latest.error = "Team worker exited unexpectedly. Check Node.js and your CLI installation.";
      await fs.writeFile(file, JSON.stringify(latest));
    }
  };
  child.once("error", () => void failed().catch(console.error));
  child.once("exit", code => { if (code !== 0) void failed().catch(console.error); });
  child.unref();
  if (body.action === "revise" && previous)
    await fs.writeFile(path.join(root,previous.id,"revised"),id);
  return reply({ok:true,task});
}
