// Trusted worker code only. Never run Git from the model's directory or
// accept a remote, Git option, hook, credential helper or command from UI.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { sign } from "node:crypto";
import { lstat, mkdir, readFile, realpath, rename, mkdtemp, writeFile } from "node:fs/promises";
import path from "node:path";
import { approvedRepository } from "./resident-repositories.mjs";

const execute=promisify(execFile);
const encode=obj=>Buffer.from(JSON.stringify(obj)).toString("base64url");
export const oid=value=>typeof value==="string" && /^[a-f0-9]{40}$/.test(value);

// Only the worker supplies credentials. In multi-owner mode every owner
// needs an explicit entry, even when the legacy installation is still set.
function workerApps(env) {
  if (env.DECK_GITHUB_APPS===undefined) return null;
  const invalid=()=>new Error("Check the worker GitHub App configuration.");
  let entries;
  try { entries=JSON.parse(env.DECK_GITHUB_APPS); } catch { throw invalid(); }
  if (!Array.isArray(entries) || !entries.length) throw invalid();
  const apps=new Map();
  for (const entry of entries) {
    const {owner,client,installation,key}=entry ?? {};
    if (typeof owner!=="string" || !/^[a-z0-9-]+$/i.test(owner) || apps.has(owner.toLowerCase()) ||
        typeof client!=="string" || !client.trim() || typeof installation!=="string" || !/^[1-9][0-9]*$/.test(installation) ||
        typeof key!=="string" || !path.isAbsolute(key) || path.resolve(key)!==key) throw invalid();
    apps.set(owner.toLowerCase(),{client,installation,key});
  }
  return apps;
}

export async function github(repo,scope="read",env=process.env,request=fetch) {
  const approved=approvedRepository(repo,env);
  if (scope!=="read" && !(env.DECK_PUBLISH_REPOSITORIES || "").split(",").includes(String(repo.id)))
    throw Error("No publishing grant for this repository.");
  const apps=workerApps(env);
  const app=apps ? apps.get(approved.name.split("/")[0].toLowerCase()) :
    {key:env.DECK_APP_KEY,client:env.DECK_APP_CLIENT,installation:env.DECK_APP_INSTALLATION};
  if (!app) throw Error("Configure a GitHub App for this repository owner.");
  const {key,client,installation}=app;
  if (!client || !/^\d+$/.test(installation) || !key || !path.isAbsolute(key)) throw Error("Configure the GitHub App on the worker.");
  const stat=await lstat(key);
  if (!stat.isFile() || stat.mode & 0o077 || stat.nlink!==1) throw Error("Use a private GitHub App key.");
  const now=Math.floor(Date.now()/1000);
  const payload=encode({alg:"RS256",typ:"JWT"})+"."+encode({iat:now-60,exp:now+480,iss:client});
  const jwt=payload+"."+sign("RSA-SHA256",Buffer.from(payload),await readFile(key)).toString("base64url");
  async function api(endpoint,token,method="GET",body) {
    const response=await request("https://api.github.com"+endpoint,{redirect:"error",method,signal:AbortSignal.timeout(15000),
      headers:{Authorization:"Bearer "+token,Accept:"application/vnd.github+json","Content-Type":"application/json"},
      body:body && JSON.stringify(body)});
    if (!response.ok) throw Error("GitHub rejected this operation ("+response.status+"). Check access and required checks.");
    return response.json();
  }
  const permissions=scope==="read"?{contents:"read"}:scope==="push"?{contents:"write"}:
    scope==="checks"?{contents:"read",pull_requests:"read",checks:"read",statuses:"read"}:
      {contents:"write",pull_requests:"write",checks:"read",statuses:"read"};
  const {token,expires_at:expiry}=await api("/app/installations/"+installation+"/access_tokens",jwt,"POST",
    {repository_ids:[repo.id],permissions});
  if (!token || !(Date.parse(expiry)>Date.now() && Date.parse(expiry)<=Date.now()+3660000)) throw Error("Invalid installation authorization.");
  const identity=await api("/repositories/"+repo.id,token);
  if (identity.id!==repo.id || identity.full_name!==repo.name || identity.default_branch!==repo.branch)
    throw Error("GitHub repository identity or default branch changed.");
  return {remote:"https://github.com/"+repo.name+".git",token,
    api:(suffix,method,body)=>api("/repos/"+repo.name+suffix,token,method,body)};
}

export async function trustedGit(cwd,args,{token,input,signal,fixture=false,index,author}={}) {
  const env={PATH:"/usr/bin:/bin",GIT_CONFIG_GLOBAL:"/dev/null",GIT_CONFIG_NOSYSTEM:"1",GIT_TERMINAL_PROMPT:"0",
    GIT_NO_REPLACE_OBJECTS:"1",GIT_ALLOW_PROTOCOL:fixture?"file":"https",GIT_NO_LAZY_FETCH:"1",
    GIT_AUTHOR_NAME:"Agent Deck",GIT_COMMITTER_NAME:"Agent Deck",GIT_AUTHOR_EMAIL:"deck@localhost",GIT_COMMITTER_EMAIL:"deck@localhost"};
  // Set only on worker-created commits. Authentication and committer stay separate.
  if (author!==undefined) {
    const match=typeof author==="string" && /^[1-9][0-9]*\+([a-zA-Z0-9-]{1,39})$/.exec(author);
    if (!match || args[2]!=="commit-tree") throw Error("Check the worker GitHub commit author.");
    env.GIT_AUTHOR_NAME=match[1];
    env.GIT_AUTHOR_EMAIL=author+"@users.noreply.github.com";
  }
  if (index) env.GIT_INDEX_FILE=index;
  if (token) Object.assign(env,{GIT_CONFIG_COUNT:"1",GIT_CONFIG_KEY_0:"http.https://github.com/.extraHeader",
    GIT_CONFIG_VALUE_0:"Authorization: Basic "+Buffer.from("x-access-token:"+token).toString("base64")});
  try {
    const child=execute("/usr/bin/git",["-c","core.hooksPath=/dev/null","-c","core.fsmonitor=false","-c","gc.auto=0",
      "-c","http.followRedirects=false","-c","credential.helper=","-c","submodule.recurse=false",...args],
      {cwd,env,timeout:90000,maxBuffer:4*1024**2,signal});
    child.child.stdin.on("error",()=>{}).end(input);
    return (await child).stdout.trimEnd();
  } catch { throw Error("Git operation failed. Check access, branch policy and repository state."); }
}

async function directory(dir) {
  await mkdir(dir,{mode:0o700,recursive:true});
  if (await realpath(dir)!==dir || (await lstat(dir)).mode & 0o077) throw Error("Use a private Git service directory.");
  return dir;
}

const locks=new Map();
async function serialize(key,work) {
  const next=(locks.get(key) ?? Promise.resolve()).catch(()=>{}).then(work);
  locks.set(key,next);
  try { return await next; }
  finally { if (locks.get(key)===next) locks.delete(key); }
}

export function taskGit(task,args,options) {
  return trustedGit(task.root,["--git-dir="+task.admin,"--work-tree="+task.folder,...args],options);
}

// Only one worker holds the cloud lease. Serialize cache mutations within
// that worker. Publish complete directories by rename and retain partials
// for operator recovery. A continuation never replaces a previous checkout.
export async function checkout(repo,id,{env=process.env,authorize=github,signal,commit,ref,requireExisting=false}={}) {
  if (!/^[a-f0-9-]{36}$/.test(id) || !Number.isSafeInteger(repo.id) || !path.isAbsolute(env.DECK_GIT_ROOT || ""))
    throw Error("Configure private repository storage.");
  const root=await directory(env.DECK_GIT_ROOT);
  const keys=Array.from(workerApps(env)?.values() ?? [],app=>app.key);
  for (const other of [env.DECK_WORKSPACE,env.DECK_PROJECTS_DIR,env.DECK_RESIDENTS_DIR,env.DECK_APP_KEY,...keys].filter(Boolean))
    if (root===other || root.startsWith(other+"/") || other.startsWith(root+"/")) throw Error("Separate Git storage from credentials and projects.");
  const auth=await authorize(repo,"read",env);
  const cache=path.join(root,String(repo.id)+".git");
  const parent=path.join(root,id);
  const branch="deck/task-"+id;
  const task={root:parent,admin:path.join(parent,"admin"),folder:path.join(parent,"files"),branch};
  const exists=async file=>lstat(file).then(()=>true,e=>{if(e.code!=="ENOENT") throw e;return false;});
  return serialize(cache,async()=>{
    if (await exists(parent)) {
      for (const dir of [parent,task.admin,task.folder]) if (await realpath(dir)!==dir) throw Error("Workspace identity changed.");
      const state=JSON.parse(await readFile(path.join(parent,"state.json"),"utf8"));
      if (state.repo!==repo.id || state.branch!==branch || !oid(state.base) ||
          await taskGit(task,["symbolic-ref","HEAD"])!=="refs/heads/"+branch)
        throw Error("Review the existing workspace.");
      return {...task,base:state.base,reused:true};
    }
    if (requireExisting) throw Error("Task checkout missing. Restore the original workspace before continuing.");
    const source=ref ?? repo.branch;
    if (!/^[\w][\w./-]*$/.test(source) || source.includes("..")) throw Error("Invalid source branch.");
    const options={...auth,signal};
    const cached=await exists(cache);
    if (cached) {
      if (await realpath(cache)!==cache) throw Error("Invalid cache.");
      await trustedGit(cache,["fetch","--no-tags",auth.remote,"refs/heads/"+source],options);
    } else {
      const tmp=await mkdtemp(path.join(root,"clone-"));
      await trustedGit(root,["clone","--bare","--no-tags","--single-branch","--branch",source,"--",auth.remote,tmp],options);
      await rename(tmp,cache);
    }
    const base=await trustedGit(cache,["rev-parse","--verify",(cached?"FETCH_HEAD":"HEAD")+"^{commit}"]);
    if (!oid(base) || (commit && commit!==base)) throw Error("Source revision changed.");
    const tmp=await mkdtemp(path.join(root,"task-"));
    const admin=path.join(tmp,"admin"),folder=await directory(path.join(tmp,"files"));
    await trustedGit(tmp,["init","--bare",admin]);
    await trustedGit(admin,["fetch","--no-tags",cache,base],{fixture:true,signal});
    await taskGit({root:tmp,admin,folder},["checkout","-b",branch,base]);
    await writeFile(path.join(tmp,"state.json"),JSON.stringify({repo:repo.id,branch,base}),{flag:"wx"});
    await rename(tmp,parent);
    return {...task,base,cached};
  });
}

// Only worker-observed values cross the broker. Never return filenames or
// private Mac paths. An unavailable observation must not fail a provider run.
export async function observeCheckout(task,signal,verifyClean=false) {
  try {
    const git=args=>taskGit(task,["--no-optional-locks",...args],{signal:signal ? AbortSignal.any([signal,AbortSignal.timeout(3000)]) : AbortSignal.timeout(3000)});
    const branch=await git(["symbolic-ref","--short","HEAD"]);
    if (task.branch && branch!==task.branch) return null;
    const head=await git(["rev-parse","HEAD"]);
    const status=await git(["status","--porcelain=v1","--untracked-files=all","-z"]);
    const paths=status.split("\0");
    let changed=0;
    for (let i=0;i<paths.length && paths[i];i++) {
      if (/[RC]/.test(paths[i].slice(0,2))) i++;
      changed++;
    }
    if (!verifyClean) return {branch,head,changed};
    // An ignored file or an incomplete scan is not proof of a clean tree.
    const clean=!changed && !(await git(["status","--porcelain=v1","--ignored=matching","--untracked-files=all","--ignore-submodules=none","-z"]));
    return {branch,head,changed,clean};
  } catch { return null; }
}
