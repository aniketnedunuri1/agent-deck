import { cloudFolder, cloudWrite, sharedRoot } from "./resident-cloud.mjs";
import { checkout } from "./resident-git.mjs";
import { verifyPermissions } from "./resident-permissions.mjs";
// Supervised private-host runner. Only the web service opens the queue.
import { randomUUID } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { runTurn as provider } from "./resident-provider.mjs";
import { workerToken } from "./resident-broker.mjs";
import { executeTurn, hostMemory, memorySample } from "./resident-execution.mjs";

const leaseGuardMs = 12_000; // Leave time to stop CLI processes before the server's 20s takeover.

function configuration(env) {
  const { DECK_WORKER_URL: origin, DECK_WORKSPACE: folder, DECK_WORKER_TOKEN_FILE: file } = env;
  const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/.exec(origin);
  if (!match || Number(match[1]) > 65535) throw Error("Use http://127.0.0.1:<port> for DECK_WORKER_URL.");
  if (env.NODE_USE_ENV_PROXY === "1" || [env.NODE_OPTIONS, ...process.execArgv].some(s => s?.includes("--use-env-proxy"))) {
    throw Error("Disable Node environment proxy routing for the loopback worker.");
  }
  if (!isAbsolute(folder || "") || !statSync(folder).isDirectory()) throw Error("Choose an absolute DECK_WORKSPACE directory.");
  const workspace = realpathSync(folder);
  const token = file === undefined ? env.DECK_WORKER_TOKEN : workerToken(file,workspace);
  if (!/^[a-zA-Z0-9_-]{43,128}$/.test(token || "")) throw Error("Missing or invalid worker credential.");
  return { url: origin + "/api/residents/worker", token, workspace, folder, root:sharedRoot(env) };
}

function checkWork({ agent, turn, task }, config) {
  if ([agent,turn].some(item=>(item?.runner ?? "exec")!=="exec")) throw Error("Invalid outbound runner.");
  if (config.root && turn?.permissions?.files==="write") cloudWrite(agent,turn);
  else {
    verifyPermissions(agent?.permissions);
    verifyPermissions(turn?.permissions);
  }
  if (config.root) cloudFolder(agent.folder,config.workspace,config.root);
  if ((!config.root && agent?.folder !== config.workspace) || realpathSync(config.folder) !== config.workspace ||
      realpathSync(config.workspace) !== config.workspace || !statSync(config.workspace).isDirectory()) {
    throw Error("Worker workspace mismatch.");
  }
  if (!turn?.id || turn.agent !== agent.id || turn.status !== "running" || turn.local !== 0 ||
      turn.taskId !== task?.id || turn.thread !== task?.thread ||
      turn.provider !== agent.provider || turn.model !== agent.model ||
      !["codex","claude","compatible"].includes(turn.provider) ||
      (turn.provider === "compatible" && !turn.model)) {
    throw Error("Worker received an invalid task or runtime.");
  }
}

// A lost acknowledgement permits resending results, never executing the call again.
// This process owns one lease. Revocation, sleep or loss of the lease ends the process.
export async function runOutbound({
  env=process.env, runTurn=provider, fetch=globalThis.fetch, availableMemory=hostMemory,
  signal=new AbortController().signal, now=Date.now, tickMs=1000,
}={}) {
  const config = configuration(env);
  async function dispatch(input) {
    const {turn,agent,signal}=input;
    if (!turn.repository) return runTurn(input);
    input.onActivity("Checking repository authorization");
    const task=await checkout(turn.repository,turn.taskId,{env,signal});
    signal.throwIfAborted();
    input.verifyLaunch();
    input.onActivity(task.branch+" · "+task.base);
    return runTurn({...input,agent:{...agent,folder:task.folder},isolatedRepository:true});
  }
  return pollQueue({config,runTurn:dispatch,fetch,availableMemory,signal,now,tickMs,
    check:work=>checkWork(work,config),details:()=>({repositories:!!env.DECK_GIT_ROOT,workspace:config.workspace,projectsRoot:config.root})});
}

export async function pollQueue({config,runTurn,fetch,availableMemory,signal,now,tickMs,check,details}) {
  const owner = randomUUID();
  const active = new Map();
  const started = new Set();
  let sequence = 0, lastAck = now();

  function timeLeft() {
    const elapsed = now() - lastAck;
    if (elapsed < 0 || elapsed >= leaseGuardMs) throw Error("Worker connection expired.");
    return leaseGuardMs - elapsed;
  }

  async function poll() {
    // Activity or results can arrive while fetch is pending. Only retire results
    // included in this exact request, after a matching acknowledgement.
    const jobs = Array.from(active, ([id,{activity,result,attempt}]) => ({id,activity,result,attempt}));
    const body = JSON.stringify({protocol:2,owner,sequence:++sequence,...details(),...memorySample(availableMemory()),jobs});
    const timeout = AbortSignal.timeout(Math.min(4000,timeLeft()));
    const sentAt = now();
    let response, data;
    try {
      response = await fetch(config.url, {
        method:"POST", redirect:"error", signal:AbortSignal.any([signal,timeout]),
        headers:{"Content-Type":"application/json", Authorization:"Bearer " + config.token}, body,
      });
      if (response.ok) data = await response.json();
      else await response.body?.cancel();
    } catch {
      return; // A network failure may have happened after the server committed.
    }
    if (signal.aborted) return;
    timeLeft();
    if (response.status >= 500) return;
    if (!response.ok) throw Error("Worker poll rejected (HTTP " + response.status + ").");
    if (data?.sequence !== sequence || !Array.isArray(data.work) || data.work.length>2 || !Array.isArray(data.cancel)) {
      throw Error("Unexpected worker acknowledgement.");
    }
    lastAck = sentAt;
    for (const job of jobs) if (job.result) active.delete(job.id);
    for (const id of data.cancel) active.get(id)?.controller.abort(Error("Stopped"));
    for (const work of data.work) {
      check(work);
      const {id} = work.turn;
      if (active.has(id) || started.has(id)) continue;
      if (active.size >= 10 || data.cancel.includes(id)) throw Error("Invalid worker assignment.");
      const job = {attempt:work.turn.attempt,controller:new AbortController(), activity:"Starting…"};
      // The broker owns permanent deduplication. Keep only a recent process-local guard.
      started.add(id);
      if (started.size > 4096) started.delete(started.values().next().value);
      active.set(id,job);
      const execute = config.root || config.mac ? input=>runTurn({...input, sharedProject:true,
        verifyLaunch:()=>{timeLeft();check(work);}}) : runTurn;
      job.done = executeTurn(work,job.controller,execute,now,activity=>{
        job.activity = (job.activity+"\n"+activity).slice(-1500);
      }).then(result=>{job.result=result;});
    }
  }

  try {
    while (!signal.aborted) {
      await poll();
      if (!signal.aborted) await sleep(Math.min(tickMs,timeLeft()),undefined,{signal});
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  } finally {
    for (const job of active.values()) job.controller.abort(Error("Worker stopped."));
    await Promise.all(Array.from(active.values(), job => job.done));
  }
}

if (import.meta.main) {
  const quit = new AbortController();
  for (const name of ["SIGINT","SIGTERM"]) process.once(name,() => quit.abort());
  runOutbound({signal:quit.signal}).catch(error => {
    console.error("Outbound worker stopped.",error.message);
    process.exitCode=1;
  });
}
