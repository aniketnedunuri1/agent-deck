// Run independently of the renderer. No HTTP listener, local SQLite queue,
// terminal inspection, or path discovery. The operator supplies every grant.
import { constants, accessSync, lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { publish } from "./resident-publish.mjs";
import { observeCheckout } from "./resident-git.mjs";
import { runHandoff, sourceGit } from "./resident-handoff.mjs";
import { pollQueue } from "./resident-outbound.mjs";
import { runTurn } from "./resident-provider.mjs";
import { hostMemory } from "./resident-execution.mjs";
import { cloudWrite } from "./resident-cloud.mjs";
import { verifyPermissions } from "./resident-permissions.mjs";

function privateFile(file) {
  const stat=lstatSync(file);
  if (realpathSync.native(file)!==file || !stat.isFile() || stat.nlink!==1 ||
      stat.uid!==process.getuid() || stat.mode & 0o077 || stat.size>65536)
    throw Error("Use a private, owner-only file.");
  return readFileSync(file,"utf8").trim();
}
const overlap=(a,b)=>a===b || a.startsWith(b+"/") || b.startsWith(a+"/");
function inspect(folder,files) {
  const stat=lstatSync(folder);
  const home=homedir();
  if (realpathSync.native(folder)!==folder || !stat.isDirectory() || folder==="/" || overlap(folder,home) && !folder.startsWith(home+"/") ||
      files.some(file=>overlap(folder,file)) ||
      [".ssh",".codex",".claude",".config",".aws",".gnupg","Library"].some(name=>overlap(folder,path.join(home,name))))
    throw Error("Select a dedicated, canonical project folder outside private state.");
  return [stat.dev,stat.ino].join("-");
}

export function grantMac({file,origin,device,tokenFile,projects}) {
  const url=new URL(origin);
  if (url.origin!==origin || url.protocol!=="https:" || !url.hostname.endsWith(".ts.net") ||
      !/^[a-f0-9-]{36}$/.test(device) || !/^[\w-]{43}$/.test(privateFile(tokenFile)) ||
      !path.isAbsolute(file) || realpathSync.native(path.dirname(file))!==path.dirname(file) ||
      !projects.length || projects.length>128) throw Error("Invalid Mac pairing.");
  const grants=[];
  for (const {projectId,folder,files,providers} of projects) {
    if (!/^[a-f0-9]{32}$/.test(projectId) || !["read","write"].includes(files) ||
        !providers.length || !providers.every(p=>["codex","claude"].includes(p)) ||
        grants.some(g=>g.projectId===projectId || overlap(g.folder,folder))) throw Error("Choose unique, non-overlapping grants.");
    grants.push({projectId,folder,files,providers,identity:inspect(folder,[file,tokenFile])});
  }
  writeFileSync(file,JSON.stringify({origin,device,tokenFile,grants}),{flag:"wx",mode:0o600});
}

function installed(provider) {
  return (process.env.PATH || "").split(":").some(dir=>{
    if (!path.isAbsolute(dir)) return false;
    try { accessSync(path.join(dir,provider),constants.X_OK); return true; } catch { return false; }
  });
}

export function runMac(file,{signal=new AbortController().signal,fetch=globalThis.fetch,
  provider=runTurn,availableMemory=hostMemory,now=Date.now,tickMs=1000,available=installed}={}) {
  const original=privateFile(file);
  const {origin,device,tokenFile,grants}=JSON.parse(original);
  const token=privateFile(tokenFile);
  if (new URL(origin).origin!==origin || !/^https:\/\/[a-z0-9.-]+\.ts\.net$/.test(origin) ||
      !/^[\w-]{43}$/.test(token) || process.env.NODE_USE_ENV_PROXY==="1" ||
      [process.env.NODE_OPTIONS,...process.execArgv].some(v=>v?.includes("--use-env-proxy")))
    throw Error("Invalid private host or proxy configuration.");
  const config={mac:true,url:origin+"/api/residents/mac",token};
  function details() {
    if (privateFile(file)!==original || privateFile(tokenFile)!==token) throw Error("Mac access changed.");
    const capabilities=[];
    for (const grant of grants) {
      if (inspect(grant.folder,[file,tokenFile])!==grant.identity) throw Error("Mac project changed.");
      for (const name of grant.providers) if (available(name))
        capabilities.push({projectId:grant.projectId,provider:name,files:name==="codex"?grant.files:"read"});
    }
    return {capabilities};
  }
  function check({agent,turn,task}) {
    const grant=grants.find(g=>g.projectId===turn.projectId);
    const capability=details().capabilities.find(c=>c.projectId===turn.projectId && c.provider===turn.provider);
    if (!grant || !capability || turn.execution!=="local" || turn.device!==device || !turn.attempt ||
        turn.provider!==agent.provider || agent.model!==turn.model || agent.runner!=="exec" ||
        turn.runner!=="exec" || turn.agent!==agent.id || turn.thread!==agent.id ||
        turn.status!=="running" || turn.local!==0 || task?.id!==turn.taskId || task.thread!==agent.id ||
        agent.accessPolicy || (agent.folder!==undefined && agent.folder!==grant.folder))
      throw Error("Mac assignment mismatch.");
    if (turn.permissions.files==="write" && capability.files==="write") cloudWrite(agent,turn);
    else { verifyPermissions(turn.permissions); verifyPermissions(agent.permissions); }
    agent.folder=grant.folder;
  }
  // Never serialize a local path or a raw exception in an activity report.
  async function execute({agent,turn,history,agentNames,task,facts,signal,onActivity,onUsage,verifyLaunch,onCheckout,onWriterState}) {
    const redact=value=>String(value).replaceAll(agent.folder,"[project]").replaceAll(homedir(),"[home]");
    async function observe(final=false) {
      if (!turn.repository) return;
      try {
        const task=await sourceGit({repo:turn.repository},{local:{folder:agent.folder}});
        onCheckout(await observeCheckout(task,final?undefined:signal,!!onWriterState),final);
      } catch { onCheckout(null,final); }
    }
    try {
      await observe();
      verifyLaunch();
      return redact(await provider({agent,turn,history,agentNames,task,facts,signal,onUsage,
        sharedProject:true,verifyLaunch,onWriterState,onActivity:text=>onActivity(redact(text))}));
    } catch { throw Error("Mac provider failed. Check the selected CLI, folder and permissions on the Mac."); }
    finally { await observe(true); }
  }
  function operation(op,signal,guard) {
    const local=grants.find(g=>g.projectId===op.projectId);
    function verify() {
      guard();
      if (op.claim.device!==device || !local || !details().capabilities.some(c=>c.projectId===op.projectId && c.provider===op.provider))
        throw Error("Mac project or provider unavailable.");
    }
    verify();
    return (op.stage==="deliver" ? publish : runHandoff)(op,{signal,local,check:verify});
  }
  return pollQueue({config,runTurn:execute,operation,fetch,availableMemory,signal,now,tickMs,check,details});
}

if (import.meta.main) {
  const [action,file,origin,device,tokenFile,...args]=process.argv.slice(2);
  if (action==="grant" && args.length%4===0) {
    const projects=[];
    for (let i=0;i<args.length;i+=4) projects.push({projectId:args[i],folder:args[i+1],files:args[i+2],providers:args[i+3].split(",")});
    grantMac({file,origin,device,tokenFile,projects});
  } else if (action==="run") {
    const quit=new AbortController();
    for (const name of ["SIGINT","SIGTERM"]) process.once(name,()=>quit.abort());
    await runMac(file,{signal:quit.signal});
  } else throw Error("Use grant CONFIG ORIGIN DEVICE TOKEN_FILE [PROJECT_ID FOLDER read|write PROVIDERS]... or run CONFIG");
}
