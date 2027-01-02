import { progressTracker, observeChanges } from "./resident-progress.mjs";
import { cloudFolder, cloudWrite, sharedRoot } from "./resident-cloud.mjs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { publish } from "./resident-publish.mjs";
import { runHandoff } from "./resident-handoff.mjs";
import { checkout, observeCheckout } from "./resident-git.mjs";
import { verifyPermissions } from "./resident-permissions.mjs";
// Supervised private-host runner. Only the web service opens the queue.
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { mkdtempSync, rmSync, realpathSync, statSync } from "node:fs";
import { lstat, opendir } from "node:fs/promises";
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
    if (turn.snapshotOnly) {
      if (!config.root || turn.repository || turn.permissions?.files!=="read") throw Error("Invalid snapshot request.");
      const folder=mkdtempSync(join(tmpdir(),"deck-question-"));
      try {
        input.verifyLaunch();
        input.onActivity("Answering from the snapshot while project files are being edited");
        return await runTurn({...input,agent:{...agent,folder},
          preparation:["Snapshot only. Project files are unavailable while edits run."]});
      } finally { rmSync(folder,{recursive:true,force:true}); }
    }
    if (!turn.repository) return runTurn(input);
    input.onWriterState?.("not-started");
    input.onActivity("Checking repository authorization");
    const task=await checkout(turn.repository,turn.workspaceId ?? turn.taskId,{env,signal,requireExisting:turn.requireExisting});
    signal.throwIfAborted();
    input.verifyLaunch();
    input.onActivity(task.branch+" · "+task.base);
    input.onCheckout(await observeCheckout(task,signal,!!input.onWriterState));
    const finishProgress=await observeChanges(task,input.onWriterState && input.onProgress,input.onActivity);
    input.onWriterState?.("running");
    try { return await runTurn({...input,agent:{...agent,folder:task.folder},isolatedRepository:true}); }
    finally { await finishProgress(); input.onCheckout(await observeCheckout(task,undefined,!!input.onWriterState),true); }
  }
  async function operation(op,signal,check) {
    if (op.claim.device!=="cloud" || !env.DECK_GIT_ROOT) throw Error("Cloud Git unavailable.");
    if (op.stage==="prepare" && (!env.DECK_RUNNER_IMAGE || !env.DECK_RUNNER_NETWORK || !["codex","claude"].includes(op.provider)))
      throw Error("Check the provider and sandbox on the destination.");
    if (op.stage==="prepare") {
      if (!/^sha256:[a-f0-9]{64}$/.test(env.DECK_RUNNER_IMAGE) || !/^(none|deck-[a-z0-9-]+)$/.test(env.DECK_RUNNER_NETWORK))
        throw Error("Invalid sandbox configuration.");
      const probe=promisify(execFile);
      const options={signal,timeout:15000,env:{PATH:"/usr/bin:/bin"}};
      await probe("/usr/bin/docker",["network","inspect",env.DECK_RUNNER_NETWORK],options);
      await probe("/usr/bin/docker",["run","--rm","--pull=never","--network=none","--read-only",
        "--cap-drop=ALL","--security-opt=no-new-privileges","--user",String(process.getuid()),
        "--entrypoint",op.provider,env.DECK_RUNNER_IMAGE,"--version"],options);
    }
    return (op.stage==="deliver" ? publish : runHandoff)(op,{env,signal,check});
  }
  return pollQueue({config,runTurn:dispatch,operation,fetch,availableMemory,signal,now,tickMs,
    check:work=>checkWork(work,config),details:()=>({snapshotQuestions:true,repositories:!!env.DECK_GIT_ROOT,workspace:config.workspace,projectsRoot:config.root})});
}

// For unversioned shared folders compare metadata locally. Don't read file
// contents or transmit names. Unsupported, changing or huge trees need review.
export async function folderStamp(folder) {
  const hash=createHash("sha256");
  const deadline=Date.now()+2000;
  let count=0;
  async function visit(path) {
    if (++count>5000 || Date.now()>deadline) throw Error("Scan limit");
    const stat=await lstat(path,{bigint:true});
    if (!stat.isDirectory() && !stat.isFile()) throw Error("Unsupported file");
    hash.update(JSON.stringify([path,String(stat.dev),String(stat.ino),String(stat.size),
      String(stat.ctimeNs),String(stat.mtimeNs),String(stat.mode)]));
    if (stat.isDirectory()) {
      if (realpathSync(path)!==path) throw Error("Folder changed");
      const entries=[];
      for await (const entry of await opendir(path)) {
        if (entries.length>=5000) throw Error("Scan limit");
        entries.push(entry.name);
      }
      for (const name of entries.sort()) await visit(join(path,name));
      if ((await lstat(path,{bigint:true})).ctimeNs!==stat.ctimeNs) throw Error("Folder changed");
    }
  }
  try { await visit(folder); return hash.digest("hex"); }
  catch { return null; }
}

export async function pollQueue({config,runTurn,fetch,availableMemory,signal,now,tickMs,check,details,operation}) {
  const owner = randomUUID();
  const active = new Map();
  const started = new Set();
  let sequence = 0, lastAck = now(), control;

  function timeLeft() {
    const elapsed = now() - lastAck;
    if (elapsed < 0 || elapsed >= leaseGuardMs) throw Error("Worker connection expired.");
    return leaseGuardMs - elapsed;
  }

  async function poll() {
    // Activity or results can arrive while fetch is pending. Only retire results
    // included in this exact request, after a matching acknowledgement.
    const jobs = Array.from(active, ([id,{activity,result,attempt,checkout,recovery,progress}]) =>
      ({id,activity,result,attempt,checkout,progress,...(result && recovery ? {recovery} : {})}));
    const receipt=control && {attempt:control.attempt,result:control.result};
    const body = JSON.stringify({operations:!!operation,operation:receipt,protocol:2,owner,sequence:++sequence,...details(),...memorySample(availableMemory()),jobs});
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
    if (receipt?.result) control=undefined;
    if (data.operation && operation && !control) {
      const op=data.operation;
      const job={attempt:op.claim.attempt,controller:new AbortController()};
      control=job;
      const signal=AbortSignal.any([job.controller.signal,AbortSignal.timeout(180000)]);
      job.done=Promise.resolve().then(()=>operation(op,signal,()=>{signal.throwIfAborted();timeLeft();}))
        .then(result=>{job.result=result;},error=>{
          job.result={error:error.code || error.name!=="Error" ? "Check the selected workspace and worker." : error.message.slice(0,350)};
        });
    }
    for (const job of jobs) {
      if (job.progress && active.get(job.id)?.progress===job.progress) delete active.get(job.id).progress;
      if (job.result) active.delete(job.id);
      else if (active.get(job.id)?.checkout===job.checkout) delete active.get(job.id).checkout;
    }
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
      if (work.turn.permissions?.files==="write") job.recovery={state:"unknown"};
      const execute = config.root || config.mac ? async input=>{
        const before=job.recovery && !input.turn.repository && await folderStamp(input.agent.folder);
        try {
          return await runTurn({...input, sharedProject:true,
            onProgress:!config.mac && input.turn.execution==="cloud" && input.turn.thread===input.agent.id ? progressTracker(value=>{job.progress=value;}) : undefined,
            onWriterState:job.recovery ? state=>{job.recovery.state=state;} : undefined,
            onCheckout:(value,final=false)=>{
              job.checkout=value;
              if (job.recovery) job.recovery[final?"after":"before"]=value;
            },
            verifyLaunch:()=>{timeLeft();check(work);}});
        } finally {
          if (before && job.recovery.state==="stopped")
            job.recovery.unchanged=before===await folderStamp(input.agent.folder);
        }
      } : runTurn;
      job.done = executeTurn(work,job.controller,execute,now,activity=>{
        job.activity = (job.activity+"\n"+activity).slice(-1500);
      }).then(result=>{
        // Reserve room for ten job receipts and their metadata in the 8 MiB poll.
        // A truncated answer could turn an incomplete plan into an approved handoff.
        if (Buffer.byteLength(JSON.stringify(result)) > Math.floor(8*1024**2/10)-32768) {
          result.answer="";
          result.error="Worker reply exceeds the delivery size. Ask for a shorter response.";
        }
        job.result=result;
      });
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
    control?.controller.abort();
    for (const job of active.values()) job.controller.abort(Error("Worker stopped."));
    await control?.done;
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
