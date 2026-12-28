// Local worker only. No task command, host working directory or Docker option
// comes from model output. Only the worker can call the Docker client.
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { stripVTControlCharacters } from "node:util";
import { redactSecrets } from "./resident-codex.mjs";

const MB = 1024 * 1024;
const skip = /^(?:\.git|\.codex|\.claude|\.ssh|\.gnupg|\.aws|\.azure|\.config|\.docker|\.npm|\.npmrc|\.yarn.*|\.env.*|\.netrc|\.vercel|\.next|\.cache|node_modules|dist|coverage|out|build|\.DS_Store|auth\.json|credentials.*|secrets?.*|id_rsa.*|id_ed25519.*|.*\.(?:key|pem|p12|pfx|sqlite.*|tsbuildinfo|log))$/i;
class Blocked extends Error {}

// A verified task may still contain untrusted files. Refuse directory aliases,
// hard links, device files and concurrent replacements. Never bind mount a path.
async function bytes(path, limit) {
  const info = await lstat(/* turbopackIgnore: true */ path);
  if (!info.isFile() || info.nlink !== 1 || info.size > limit || await realpath(path) !== path)
    throw new Blocked("Unsafe file or verification size limit exceeded.");
  const file = await open(/* turbopackIgnore: true */ path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const current = await file.stat();
    if (current.dev !== info.dev || current.ino !== info.ino || await realpath(path) !== path)
      throw new Blocked("Verification files changed. Retry when edits finish.");
    const data = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < data.length) {
      const {bytesRead} = await file.read(data, offset, data.length - offset, offset);
      if (!bytesRead) throw new Blocked("Verification files changed. Retry when edits finish.");
      offset += bytesRead;
    }
    return data;
  } finally { await file.close(); }
}

async function snapshot(cwd, signal) {
  const files = new Map();
  let size = 0, count = 0;
  const dirs = [""];
  for (const dir of dirs) {
    const base = join(cwd, dir);
    if (await realpath(base) !== base) throw new Blocked("Verify a canonical worktree.");
    for (const entry of await readdir(/* turbopackIgnore: true */ base, {withFileTypes:true})) {
      signal.throwIfAborted();
      if (skip.test(entry.name)) continue;
      if (++count > 30000) throw new Blocked("Verification snapshot exceeds 30,000 entries.");
      const relative = join(dir, entry.name);
      if (entry.isDirectory()) { dirs.push(relative); continue; }
      if (!entry.isFile() || entry.name === "npm-shrinkwrap.json")
        throw new Blocked("Verification requires ordinary files and an npm lockfile. Remove links and shrinkwrap files.");
      const path = join(cwd, relative);
      const data = await bytes(path, Math.min(32 * MB, 128 * MB - size));
      size += data.length;
      files.set(relative, {data, executable:!!((await lstat(/* turbopackIgnore: true */ path)).mode & 0o111)});
    }
  }
  return files;
}

function fingerprint(files) {
  const hash=createHash("sha256");
  for (const name of [...files.keys()].sort()) {
    const {executable,data}=files.get(name);
    hash.update(JSON.stringify([name,executable,data.length])).update(data);
  }
  return hash.digest("hex");
}

export async function verificationDigest(cwd,signal) {
  return fingerprint(await snapshot(cwd,signal));
}

function dependencies(files) {
  let pkg, lock;
  try {
    pkg = JSON.parse(files.get("package.json").data);
    lock = JSON.parse(files.get("package-lock.json").data);
  } catch { /* handled below */ }
  if (!pkg?.scripts?.test || ![2,3].includes(lock?.lockfileVersion) || !lock.packages?.[""])
    throw new Blocked("Verification needs an npm test script and package-lock.json v2 or v3.");
  const blobs = new Map();
  for (const [name, item] of Object.entries(lock.packages)) {
    if (!name || (item?.inBundle === true && !item.resolved && !item.integrity)) continue;
    // Only canonical public registry tarballs can ever cause a host request.
    const id = name.split("node_modules/").at(-1);
    if (typeof item?.version !== "string" || typeof item?.integrity !== "string" ||
        !/^(?:@[\w.~-]+\/)?[\w.~-]+$/.test(id) ||
        !/^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(item?.version) ||
        item.resolved !== "https://registry.npmjs.org/"+id+"/-/"+id.split("/").at(-1)+"-"+item.version+".tgz" ||
        item.resolved.split("/").some(part => part === "." || part === "..") ||
        !/^sha512-[A-Za-z0-9+/]{86}==$/.test(item.integrity) || item.link)
      throw new Blocked("Verification requires SHA-512 pinned public npm registry packages.");
    if (item.optional && ((item.os && !item.os.includes("linux")) ||
        (item.cpu && !item.cpu.includes(process.arch)) || (item.libc && !item.libc.includes("glibc")))) continue;
    const digest = Buffer.from(item.integrity.slice(7),"base64").toString("hex");
    blobs.set(digest,item.resolved);
  }
  if (blobs.size > 4000) throw new Blocked("Too many verification dependencies.");
  return blobs;
}

async function packageData(digest, url, internet, signal, request) {
  const name = join("_cacache/content-v2/sha512", digest.slice(0,2), digest.slice(2,4), digest.slice(4));
  const limit = 96 * MB;
  let data;
  try { data = await bytes(join(process.env.HOME || homedir(),".npm",name),limit); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
    if (!internet) throw new Blocked("Missing npm cache entry. Enable npm downloads or prefill the worker cache.");
    const response = await request(url, {
      signal:AbortSignal.any([signal,AbortSignal.timeout(30000)]),
      redirect:"error", credentials:"omit", cache:"no-store",
    });
    if (!response.ok) throw new Blocked("A pinned npm package could not be downloaded.");
    const chunks = [];
    let total = 0;
    for await (const chunk of response.body) {
      total += chunk.length;
      if (total > limit) throw new Blocked("npm tarball exceeds the size limit.");
      chunks.push(chunk);
    }
    data = Buffer.concat(chunks);
  }
  if (createHash("sha512").update(data).digest("hex") !== digest)
    throw new Blocked("npm package integrity mismatch.");
  return {name:"cache/"+name,data};
}

// Feed small records over stdin. The receiver has no network and no access to
// host paths. Never let an archive reader follow symlinks or restore ownership.
const receive = [
  "const fs=require('node:fs'), path=require('node:path');",
  "for(const dir of ['home','cache','work']) fs.mkdirSync(dir);",
  "const lines=require('node:readline').createInterface({input:process.stdin});",
  "lines.on('line',line=>{",
  "const [name,first,mode,data]=JSON.parse(line);",
  "fs.mkdirSync(path.dirname(name),{recursive:true});",
  "fs.writeFileSync(name,Buffer.from(data,'base64'),{flag:first?'wx':'a',mode});",
  "});",
].join("\n");

function* records(name,data,executable=false) {
  const chunk = 128 * 1024;
  for (let i = 0; i === 0 || i < data.length; i += chunk)
    yield JSON.stringify([name,i===0,executable?0o755:0o644,data.subarray(i,i+chunk).toString("base64")])+"\n";
}

async function* inputs(files, blobs, internet, signal, request, progress) {
  for (const [name,file] of files) {
    signal.throwIfAborted();
    yield* records("work/"+name,file.data,file.executable);
  }
  let remaining = 512 * MB;
  const packages = Array.from(blobs);
  const interval = 4 * Math.max(5, Math.ceil(packages.length/40));
  for (let i = 0; i < packages.length; i += 4) {
    if (i && i % interval === 0) progress("Staged "+i+" of "+packages.length+" pinned npm packages…");
    signal.throwIfAborted();
    const batch = await Promise.all(packages.slice(i,i+4).map(([digest,url]) =>
      packageData(digest,url,internet,signal,request)));
    for (const {name,data} of batch) {
      remaining -= data.length;
      if (remaining < 0) throw new Blocked("npm cache exceeds 512 MiB.");
      yield* records(name,data);
    }
  }
}

async function docker(args,{signal,input}) {
  const mac = process.platform === "darwin";
  const cli = mac ? "/Applications/Docker.app/Contents/Resources/bin/docker" : "/usr/bin/docker";
  const socket = mac ? join(homedir(),".docker/run/docker.sock") : "/var/run/docker.sock";
  const proc = spawn(cli,["--host","unix://"+socket,...args],{
    cwd:dirname(cli), env:{PATH:"/usr/bin:/bin",HOME:"/var/empty"},
    signal, killSignal:"SIGKILL", stdio:[input?"pipe":"ignore","pipe","pipe"],
  });
  let output = "";
  const append = chunk => { output = (output + chunk.toString("utf8")).slice(-32768); };
  proc.stdout.on("data",append);
  proc.stderr.on("data",append);
  const done = new Promise((resolve,reject)=>{
    proc.once("error",reject);
    proc.once("close",code=>resolve({code,output}));
  });
  try {
    const [result] = await Promise.all([done,input && pipeline(input,proc.stdin,{signal})]);
    return result;
  } catch (error) {
    proc.kill("SIGKILL");
    throw error;
  }
}

function clean(output) {
  return redactSecrets(stripVTControlCharacters(output))
    .replace(/[\p{Cf}\p{Cc}]/gu, c => "\n\t".includes(c) ? c : "")
    .replace(/https?:\/\/\S+@/gi,"[redacted]@").trim().slice(-6000);
}

export async function verifyWorkspace({cwd,signal,expectedDigest,onProgress=()=>{},internet=false},
  {run=docker,request=fetch}={}) {
  const name = "deck-verify-"+randomUUID();
  const timer = AbortSignal.timeout(15 * 60 * 1000);
  const stop = new AbortController();
  const active = AbortSignal.any([stop.signal,timer,...(signal?[signal]:[])]);
  const blocked = summary=>({status:"blocked",summary,output:""});
  let started = false, result;
  let message = "Could not read the task snapshot.";
  const progress = text=>{ active.throwIfAborted(); onProgress(text); active.throwIfAborted(); };
  async function execute() {
    progress("Preparing a private copy for verification…");
    const files = await snapshot(cwd,active);
    if (expectedDigest && fingerprint(files)!==expectedDigest)
      return blocked("Files changed before verification. Retry when edits finish.");
    const blobs = dependencies(files);
    const browser=!!JSON.parse(files.get("package.json").data).scripts["test:browser"];
    const image=browser ? "agent-deck-checks:node24-chromium" : "node:24-bookworm";
    message = "Start local Docker with "+image+" available and retry verification.";
    progress("Starting isolated Node 24 verification…");
    const launch = await run(["run","--detach","--rm","--name",name,"--pull=never",
      "--network=none","--user=1000:1000","--read-only","--cap-drop=ALL","--security-opt=no-new-privileges",
      "--pids-limit=512","--memory=6g","--cpus=2","--log-driver=none",
      "--tmpfs","/sandbox:rw,exec,nosuid,nodev,size=3g,mode=1777",
      "--tmpfs","/tmp:rw,exec,nosuid,nodev,size=512m,mode=1777",
      "--env","HOME=/sandbox/home","--env","CI=true","--env","NEXT_TELEMETRY_DISABLED=1",
      "--env","ELECTRON_SKIP_BINARY_DOWNLOAD=1","--env","npm_config_cache=/sandbox/cache",
      ...(browser ? ["--shm-size=384m","--env","CHROME_BIN=/usr/bin/chromium"] : []),
      "--workdir=/sandbox",image,"sleep","930"],{signal:active});
    if (launch.code !== 0) return blocked(message);
    started = true;
    progress(internet ? "Checking pinned npm packages and fetching missing tarballs…" : "Checking offline npm packages…");
    message = "Unable to stage the isolated task and npm dependencies.";
    const copied = await run(["exec","-i",name,"node","-e",receive],{
      signal:active,input:inputs(files,blobs,internet===true,active,request,progress),
    });
    if (copied.code !== 0) return blocked(message);
    const checks = [
      ["npm ci","npm","ci","--offline","--ignore-scripts","--no-audit","--no-fund","--include=dev"],
      ["npm test","npm","test"],
      ["Build","npm","run","build","--if-present"],
    ];
    if (files.has("tsconfig.json") && JSON.parse(files.get("package-lock.json").data).packages["node_modules/typescript"])
      checks.push(["TypeScript","node","node_modules/typescript/bin/tsc","--noEmit"]);
    if (browser) checks.push(["Headless Chromium","npm","run","test:browser"]);
    let output = "";
    for (const [label,...command] of checks) {
      message = "Verification interrupted during "+label+".";
      progress("Isolated verification · "+label);
      const check = await run(["exec","--workdir=/sandbox/work",name,...command],{signal:active});
      active.throwIfAborted();
      if (check.code === null || check.code === 125 || check.code === 137) return blocked(message);
      output = clean(output+"\n"+label+"\n"+check.output);
      if (check.code !== 0 && label === "npm ci" && /ENOTCACHED/i.test(check.output)) {
        const summary = /ERESOLVE|peer dependency/i.test(check.output)
          ? "Offline install blocked. Check conflicting dependency versions in package.json."
          : "Offline install blocked. Check the lockfile and cached npm packages.";
        return {status:"blocked",summary,output};
      }
      if (check.code !== 0 && /listen EPERM|No usable sandbox|Failed to move to new namespace|ENOTCACHED|browserType\.launch:.*doesn.t exist/i.test(check.output))
        return {status:"blocked",summary:label+" needs a working isolated runtime. Review the worker image.",output};
      if (check.code !== 0) return {status:"failed",summary:label+" failed (exit "+check.code+").",output};
    }
    return {status:"passed",summary:"Isolated verification passed.",output};
  }
  try { result = await execute(); }
  catch (error) {
    result = blocked(signal?.aborted ? "Verification cancelled." : timer.aborted ? "Verification timed out." :
      error instanceof Blocked ? error.message : message);
  } finally {
    stop.abort();
    // The non-interactive sleep also bounds container lifetime if the worker exits.
    if (started) {
      try {
        const removed = await run(["rm","--force",name],{signal:AbortSignal.timeout(15000)});
        if (removed.code !== 0) throw Error();
      } catch { result = blocked("Could not confirm verification container cleanup. Check Docker."); }
    }
  }
  if (result.status === "passed" && signal?.aborted) return blocked("Verification cancelled.");
  return result;
}
