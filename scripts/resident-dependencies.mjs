// Dependency preparation runs only inside an approved, verified task checkout.
// Stage beside the checkout so cancellation never exposes a partial install.
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";

const run = promisify(execFile);
const clone = constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL;
const sections = ["dependencies","devDependencies","optionalDependencies","peerDependencies"];
const npmName = /^(?:@[a-z0-9_~-][\w.~-]*\/)?[a-z0-9_~-][\w.~-]*$/i;

async function stat(file) {
  try { return await lstat(/* turbopackIgnore: true */ file); }
  catch (error) { if (error.code!=="ENOENT") throw error; }
}

async function text(file) {
  const info = await stat(file);
  if (!info) return;
  if (!info.isFile() || info.size>16*1024*1024) throw Error("Unsafe dependency metadata in project.");
  return readFile(/* turbopackIgnore: true */ file,"utf8");
}

function json(raw) {
  try { return JSON.parse(raw); } catch { return null; }
}

// Next's flat config adapts these plugins to ESLint 10. Only allow the
// reviewed peer references, never arbitrary override targets or sources.
const nextPeers = {
  "eslint-config-next@16.5.0": {
    "eslint-plugin-import@2.32.0": {eslint:"$eslint"},
    "eslint-plugin-jsx-a11y@6.10.2": {eslint:"$eslint"},
    "eslint-plugin-react@7.37.5": {eslint:"$eslint"},
  },
};

function supported(pkg,lock) {
  if (!pkg || typeof pkg!=="object" || pkg.workspaces ||
      (pkg.overrides && (pkg.devDependencies?.eslint!=="^10" || !isDeepStrictEqual(pkg.overrides,nextPeers))) ||
      ![2,3].includes(lock?.lockfileVersion) ||
      !lock.packages?.[""] || sections.some(key=>!isDeepStrictEqual(pkg[key],lock.packages[""][key]))) return false;
  for (const [name,entry] of Object.entries(lock.packages)) {
    if (!entry || typeof entry!=="object" || entry.link) return false;
    if (name) {
      const parts = name.split("/node_modules/");
      if (!parts[0].startsWith("node_modules/")) return false;
      parts[0] = parts[0].slice("node_modules/".length);
      if (!parts.every(part=>npmName.test(part))) return false;
      if (!(entry.inBundle===true && !entry.resolved && !entry.integrity) &&
          (!/^https:\/\/registry\.npmjs\.org\/[\w@./~-]+\.tgz$/.test(entry.resolved) ||
          !/^sha512-[A-Za-z0-9+/]{86}==$/.test(entry.integrity))) return false;
    }
    for (const key of sections) {
      for (const [dep,version] of Object.entries(entry[key] || {})) {
        if (!npmName.test(dep) || typeof version!=="string" ||
            !/^(?:npm:(?:@[\w.-]+\/)?[\w.-]+@)?[\w^~>=<.* |+-]+$/.test(version)) return false;
      }
    }
  }
  return true;
}

// npm's hidden lock describes the platform-specific subset actually installed.
// Check every mandatory package and reject unrelated or mismatching installations.
async function matches(root,lock) {
  const installed = json(await text(join(root,"node_modules/.package-lock.json")))?.packages;
  if (!installed || typeof installed!=="object") return false;
  for (const [name,pkg] of Object.entries(lock.packages)) {
    if (name && !pkg.optional && !Object.hasOwn(installed,name)) return false;
  }
  for (const [name,pkg] of Object.entries(installed)) {
    const pinned = lock.packages[name];
    if (!name || !pinned || !pkg || pkg.version!==pinned.version || pkg.integrity!==pinned.integrity) return false;
  }
  for (const dep of [...Object.keys(lock.packages[""].dependencies || {}),...Object.keys(lock.packages[""].devDependencies || {})]) {
    if (Object.hasOwn(lock.packages[""].optionalDependencies || {},dep)) continue;
    const location = join(root,"node_modules",dep);
    if (!Object.hasOwn(installed,"node_modules/"+dep) || !(await stat(location))?.isDirectory() ||
        await realpath(location)!==location || !(await stat(join(location,"package.json")))?.isFile()) return false;
  }
  return true;
}

// Copy ordinary files (copy-on-write where supported), never shared hard links.
// npm executables are relative symlinks. Check both the link and its destination.
async function copyInstalled(source,dest,signal) {
  const dirs = [""];
  await mkdir(dest);
  const pending = [];
  async function copy(parent,entry) {
    if ([".cache",".npmrc",".git",".env",".DS_Store"].includes(entry.name) || entry.name.startsWith(".env.")) return;
    const file = join(parent,entry.name);
    const from = join(source,file), to = join(dest,file);
    if (entry.isDirectory()) {
      await mkdir(to);
      dirs.push(file);
    } else if (entry.isFile()) {
      await copyFile(from,to,clone);
    } else if (entry.isSymbolicLink()) {
      const link = await readlink(from);
      const target = resolve(dirname(from),link);
      if (basename(parent)!==".bin" || isAbsolute(link) || !target.startsWith(source+sep) || await realpath(from)!==target ||
          !(await stat(target))?.isFile()) throw Error("Unsafe dependency symlink.");
      await symlink(link,to);
    } else throw Error("Unsupported file in dependencies.");
  }
  async function flush() {
    const results = await Promise.allSettled(pending.splice(0));
    const failed = results.find(r=>r.status==="rejected");
    if (failed) throw failed.reason;
  }
  for (const parent of dirs) {
    signal.throwIfAborted();
    const path = join(source,parent);
    if (await realpath(path)!==path) throw Error("Dependency directory changed.");
    for (const entry of await readdir(path,{withFileTypes:true})) {
      pending.push(copy(parent,entry));
      if (pending.length>=32) { await flush(); signal.throwIfAborted(); }
    }
    await flush();
  }
}

// Copy only integrity-addressed npm registry blobs. npm gets no ambient secrets,
// registry configuration, project scripts, Git access, or writable user cache.
async function offline(node,stage,manifest,lock,signal) {
  const npm = join(dirname(node),"../lib/node_modules/npm/bin/npm-cli.js");
  if (!(await stat(npm))?.isFile()) return false;
  const cache = join(stage,"cache");
  const wanted = new Set(Object.values(lock.packages).map(entry=>entry.integrity).filter(Boolean));
  for (const integrity of wanted) {
    signal.throwIfAborted();
    const digest = Buffer.from(integrity.slice(7),"base64").toString("hex");
    const file = join("_cacache/content-v2/sha512",digest.slice(0,2),digest.slice(2,4),digest.slice(4));
    const source = join(process.env.HOME || homedir(),".npm",file);
    if (!(await stat(source))?.isFile() || await realpath(source)!==source) continue;
    await mkdir(dirname(join(cache,file)),{recursive:true});
    await copyFile(source,join(cache,file),clone);
  }
  const pkg = Object.fromEntries(sections.map(key=>[key,manifest[key]]));
  if (manifest.overrides) pkg.overrides = manifest.overrides;
  await writeFile(join(stage,"package.json"),JSON.stringify(pkg));
  await writeFile(join(stage,"package-lock.json"),JSON.stringify({lockfileVersion:3,packages:lock.packages}));
  await run(node,[npm,"ci","--offline","--ignore-scripts","--no-audit","--no-fund","--include=dev",
    "--userconfig=/dev/null","--globalconfig="+join(stage,"empty"),"--cache="+cache],{
    cwd:stage,signal,timeout:60000,killSignal:"SIGKILL",env:{
      HOME:stage,PATH:dirname(node),TMPDIR:stage,GIT_ALLOW_PROTOCOL:"",GIT_TERMINAL_PROMPT:"0",
    },
  });
  return true;
}

export async function prepareDependencies({project,dir,node,signal,onActivity,verifyLaunch}) {
  const report = message=>{ onActivity(message); return message; };
  const check = ()=>{ signal.throwIfAborted(); verifyLaunch(); };
  check();
  if (dir===project || dir.startsWith(project+sep) || project.startsWith(dir+sep) ||
      await realpath(dir)!==dir || await realpath(project)!==project) {
    throw Error("Dependency setup requires a separate task worktree.");
  }
  const manifest = await text(join(dir,"package.json"));
  if (manifest===undefined) return;
  const pkg = json(manifest);
  const modules = join(dir,"node_modules");
  const existing = await stat(modules);
  if (existing && !existing.isDirectory()) throw Error("Task node_modules must be a local directory.");
  const raw = await text(join(dir,"package-lock.json"));
  const lock = json(raw);
  if (!supported(pkg,lock) || await stat(join(dir,"npm-shrinkwrap.json"))) {
    return report("Automatic setup skipped. A matching npm registry lockfile is required.");
  }
  if (existing) {
    return report(await matches(dir,lock) ? "Reusing task dependencies." :
      "Task dependencies differ from the lockfile. Existing files preserved. Review before testing.");
  }
  if (Object.keys(lock.packages).length===1) return;
  const stage = await mkdtemp(join(dirname(dir),".deps-"));
  const prepared = join(stage,"node_modules");
  const source = join(project,"node_modules");
  let copied = false;
  try {
    try {
      if ((await stat(source))?.isDirectory() && await text(join(project,"package.json"))===manifest &&
          await text(join(project,"package-lock.json"))===raw && await matches(project,lock)) {
        onActivity("Copying locked dependencies into the task worktree…");
        await copyInstalled(source,prepared,signal);
        copied = true;
      } else {
        onActivity("Preparing cached npm packages offline with scripts disabled…");
        if (!await offline(node,stage,pkg,lock,signal)) throw Error();
      }
      if (!await matches(stage,lock)) throw Error();
    } catch {
      check();
      return report("Dependency setup unavailable. Check local packages or offline npm cache before testing.");
    }
    if (await text(join(dir,"package.json"))!==manifest || await text(join(dir,"package-lock.json"))!==raw ||
        await stat(modules)) throw Error("Task dependencies changed during setup. Review before retrying.");
    check();
    await rename(prepared,modules);
    return report(copied ? "Copied locked dependencies into the task worktree." : "Installed offline npm packages without scripts.");
  } finally {
    await rm(stage,{recursive:true,force:true});
  }
}
