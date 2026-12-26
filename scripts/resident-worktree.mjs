import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { redactSecrets } from "./resident-codex.mjs";

export function initWorktrees(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS resident_worktrees(
    taskId TEXT PRIMARY KEY REFERENCES tasks(id), project TEXT NOT NULL,
    path TEXT UNIQUE NOT NULL, admin TEXT NOT NULL, base TEXT NOT NULL,
    diff TEXT NOT NULL DEFAULT '', checks TEXT NOT NULL DEFAULT '', state TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS resident_worktree_sync(
    taskId TEXT PRIMARY KEY REFERENCES resident_worktrees(taskId), branch TEXT NOT NULL, pending TEXT
  )`);
}

export function getWorktree(db,taskId) {
  return db.prepare("SELECT path,base,diff,checks,state FROM resident_worktrees WHERE taskId=?").get(taskId) ?? null;
}

// Use Mission's detached worktree boundary. Never forward Git directory,
// index, credential, config or service variables into repository commands.
function git(cwd,args,index) {
  const result = spawnSync("git",["-c","core.hooksPath=/dev/null","-c","core.fsmonitor=false",
    "-c","maintenance.auto=false","-c","gc.auto=0","-c","submodule.recurse=false","-c","core.untrackedCache=false",...args],{
    cwd,encoding:"utf8",timeout:8000,killSignal:"SIGKILL",maxBuffer:2_000_000,
    env:{PATH:process.env.PATH,GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:"/dev/null",
      GIT_TERMINAL_PROMPT:"0",GIT_ALLOW_PROTOCOL:"",GIT_NO_LAZY_FETCH:"1",GIT_OPTIONAL_LOCKS:"0",
      ...(index ? {GIT_INDEX_FILE:index} : {})}
  });
  if (result.status === 2 && args.includes("--check")) return "Whitespace problems detected";
  if (result.status !== 0) throw Error("Git operation failed. Check the repository, committed HEAD and task worktree.");
  return result.stdout.trimEnd();
}

function canonical(dir) {
  return realpathSync(/* turbopackIgnore: true */ dir);
}

function repository(cwd) {
  const [top,common,admin,head,branch] = git(cwd,["rev-parse","--show-toplevel","--git-common-dir",
    "--absolute-git-dir","HEAD^{commit}","--symbolic-full-name","HEAD"]).split("\n");
  if (canonical(cwd)!==cwd || top!==cwd || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head)) {
    throw Error("Choose the root of a trusted Git repository with a committed HEAD.");
  }
  const keys = git(cwd,["config","--name-only","--list"]);
  if (/^filter\..*\.(clean|smudge|process)$/im.test(keys)) {
    throw Error("Workspace writes cannot run repository Git filters.");
  }
  return {common:canonical(path.resolve(cwd,common)),admin,head,branch};
}

// The checkout, Git common directory and linked-worktree registration
// must all survive a restart. A path alone can be reused for another repo.
export function repositoryIdentity(cwd) {
  const {common,admin}=repository(cwd);
  return JSON.stringify([cwd,common,admin].map(dir=>{
    const {dev,ino,birthtimeNs}=lstatSync(/* turbopackIgnore: true */ dir,{bigint:true});
    return [dir,String(dev),String(ino),String(birthtimeNs)];
  }));
}

// Codex records the main checkout for linked worktrees, even when the
// approved source is itself a linked worktree. This is never a launch path.
export function projectTrustRoot(cwd) {
  try {
    const common = canonical(path.resolve(cwd,git(cwd,["rev-parse","--git-common-dir"])));
    if (path.basename(common)===".git") return path.dirname(common);
  } catch { /* A direct read-only project may have no Git metadata. */ }
}

function marker(file) {
  const stat = lstatSync(/* turbopackIgnore: true */ file);
  if (!stat.isFile() || stat.size>8192) throw Error("Invalid worktree metadata.");
  return readFileSync(/* turbopackIgnore: true */ file,"utf8").trimEnd();
}

function verify(row,cwd,parent,source=repository(cwd)) {
  try {
    // Verify *both* pointers, the detached HEAD and the common directory
    // before asking Git to load any configuration from the task tree.
    const {path:dir,admin,base} = row;
    const link = path.join(dir,".git");
    if (row.project===cwd && path.dirname(dir)===parent && canonical(dir)===dir &&
      path.dirname(admin)===path.join(source.common,"worktrees") && canonical(admin)===admin &&
      marker(link)==="gitdir: "+admin && marker(path.join(admin,"gitdir"))===link &&
      marker(path.join(admin,"HEAD"))===base &&
      canonical(path.resolve(admin,marker(path.join(admin,"commondir"))))===source.common &&
      !lstatSync(/* turbopackIgnore: true */ path.join(admin,"config.worktree"),{throwIfNoEntry:false})) {
      const tree = repository(dir);
      if (tree.admin===admin && tree.common===source.common && tree.head===base) return dir;
    }
  } catch { /* Never expose Git diagnostics or recreate missing edits. */ }
  throw Error("Task worktree missing or changed. Inspect the retained files before continuing.");
}

export function validateWorktree(db,taskId,cwd,root) {
  const row = db.prepare("SELECT * FROM resident_worktrees WHERE taskId=?").get(taskId);
  return verify(row,cwd,path.join(canonical(root),"worktrees"));
}

// Omit only an unchanged, tracked project config in a verified detached
// checkout. Never load its plugins/MCP, touch the source checkout or discard
// edits on retry. Leave other layers to the provider's fail-closed check.
function omitProjectConfig(dir,base) {
  const name = ".codex/config.toml";
  const file = path.join(dir,name);
  const stat = lstatSync(/* turbopackIgnore: true */ file,{throwIfNoEntry:false});
  if (!stat?.isFile() || canonical(file)!==file) return;
  const entry = git(dir,["ls-tree",base,"--",name]);
  const blob = /^100644 blob ([a-f0-9]+)\t/.exec(entry)?.[1];
  if (!blob || (stat.mode & 0o111) ||
      git(dir,["ls-files","--stage","--",name])!==`100644 ${blob} 0\t${name}` ||
      git(dir,["hash-object","--no-filters","--",name])!==blob) return;
  // The per-worktree index keeps the omission out of status and commits.
  // Retain the original outside the checkout even if a concurrent edit races us.
  const saved = mkdtempSync(path.join(path.dirname(dir),".project-config-"));
  git(dir,["update-index","--skip-worktree","--",name]);
  try {
    renameSync(/* turbopackIgnore: true */ file,path.join(saved,"config.toml"));
  } catch {
    git(dir,["update-index","--no-skip-worktree","--",name]);
    throw Error("Unable to isolate the task’s Codex configuration.");
  }
}

// Older trees recorded the base but not the source branch. Only infer
// continuity when the source checkout's own reflog reaches that commit
// without crossing a checkout. This also works for a linked source tree.
function sameCheckout(cwd,base) {
  for (const entry of git(cwd,["reflog","show","-n","256","--format=%H%x09%gs","HEAD"]).split("\n")) {
    if (entry.includes("\tcheckout:")) break;
    if (entry.startsWith(base+"\t")) return true;
    if (!entry.includes("\tcommit")) break;
  }
  return false;
}

function cleanForSync(dir,target) {
  // Include ignored files. Only the ignored dependency directory can stay,
  // and never let a new tracked path replace it.
  const files = git(dir,["status","--porcelain","-z","--ignored=matching","--untracked-files=normal",
    "--ignore-submodules=none"]);
  if (files && (files!=="!! node_modules/\0" || git(dir,["ls-tree",target,"--","node_modules"]))) return false;
  // Git status hides assume-unchanged and skip-worktree entries. Permit
  // only the absent project config that Agent Deck isolates itself.
  for (const entry of git(dir,["ls-files","-v","-z"]).split("\0")) {
    if (!entry || entry.startsWith("H ")) continue;
    if (entry!=="S .codex/config.toml" ||
        lstatSync(/* turbopackIgnore: true */ path.join(dir,".codex/config.toml"),{throwIfNoEntry:false})) return false;
  }
  return true;
}

function syncWorktree(db,row,cwd,parent,source,onActivity) {
  const {taskId,path:dir,base,branch,pending} = row;
  const target = source.head;
  function keep(reason) {
    onActivity("Kept task at "+base.slice(0,8)+" · "+reason);
    return base;
  }
  // A crash can leave Git at the recorded target before SQLite advances.
  // Recover only that exact detached HEAD, with both Git pointers verified.
  if (pending && pending!==base) {
    try {
      verify(row,cwd,parent,source);
    } catch {
      verify({...row,base:pending},cwd,parent,source);
      db.prepare("UPDATE resident_worktrees SET base=? WHERE taskId=?").run(pending,taskId);
      db.prepare("UPDATE resident_worktree_sync SET pending=NULL WHERE taskId=?").run(taskId);
      onActivity("Recovered task sync to "+pending.slice(0,8));
      return pending;
    }
  } else verify(row,cwd,parent,source);

  if (!source.branch?.startsWith("refs/heads/") || (branch && branch!==source.branch)) {
    return keep("Source branch changed or unknown");
  }
  if (!branch) {
    if (!sameCheckout(cwd,base)) return keep("Cannot confirm prior source branch");
    db.prepare("INSERT INTO resident_worktree_sync(taskId,branch) VALUES(?,?)").run(taskId,source.branch);
  }
  if (base===target) return base;
  // Any commit reachable only from the task means this would discard history.
  if (git(cwd,["rev-list","-1",target+".."+base])) return keep("Source history diverged");
  if (!cleanForSync(dir,target)) return keep("Local task changes preserved");
  // Record intent before modifying Git. No reset, clean, merge or network.
  db.prepare("UPDATE resident_worktree_sync SET pending=? WHERE taskId=?").run(target,taskId);
  git(dir,["checkout","--detach","--no-overwrite-ignore",target]);
  verify({...row,base:target},cwd,parent,source);
  db.prepare("UPDATE resident_worktrees SET base=?,diff='',checks='' WHERE taskId=?").run(target,taskId);
  db.prepare("UPDATE resident_worktree_sync SET pending=NULL WHERE taskId=?").run(taskId);
  onActivity("Synced clean task "+base.slice(0,8)+" → "+target.slice(0,8));
  return target;
}

export function prepareWorktree(db,taskId,cwd,root,onActivity=()=>{}) {
  if (!db.prepare("SELECT 1 FROM tasks WHERE id=? AND project=?").get(taskId,cwd)) {
    throw Error("Task does not belong to this repository.");
  }
  const parent = path.join(canonical(root),"worktrees");
  const source = repository(cwd);
  const existing = db.prepare(`SELECT w.*,s.branch,s.pending FROM resident_worktrees w
    LEFT JOIN resident_worktree_sync s USING(taskId) WHERE taskId=?`).get(taskId);
  if (existing) {
    const base = syncWorktree(db,existing,cwd,parent,source,onActivity);
    omitProjectConfig(existing.path,base);
    db.prepare("UPDATE resident_worktrees SET state='running' WHERE taskId=?").run(taskId);
    return existing.path;
  }

  if (parent===cwd || parent.startsWith(cwd+path.sep) || cwd.startsWith(parent+path.sep)) {
    throw Error("Keep task worktrees separate from the source repository.");
  }
  const base = source.head;
  mkdirSync(parent,{recursive:true,mode:0o700});
  if (canonical(parent)!==parent) throw Error("Task worktree directory cannot be a symlink.");
  const dir = path.join(parent,randomUUID());
  git(cwd,["worktree","add","--detach",dir,base]);
  const admin = marker(path.join(dir,".git")).slice("gitdir: ".length);
  verify({project:cwd,path:dir,admin,base},cwd,parent,source);
  db.prepare(`INSERT INTO resident_worktrees(taskId,project,path,admin,base,state)
    VALUES(?,?,?,?,?,'running')`).run(taskId,cwd,dir,admin,base);
  db.prepare("INSERT INTO resident_worktree_sync(taskId,branch) VALUES(?,?)").run(taskId,source.branch);
  omitProjectConfig(dir,base);
  return dir;
}

// Never stage the operator's changes. A disposable index makes new files
// visible to diff while leaving the actual task index alone.
function review(row) {
  const dir = verify(row,row.project,path.dirname(row.path));
  const temp = mkdtempSync(path.join(path.dirname(dir),".review-"));
  try {
    const index = path.join(temp,"index");
    git(dir,["read-tree",row.base],index);
    git(dir,["add","--intent-to-add","--","."],index);
    const args = ["--no-ext-diff","--no-textconv","--no-color","--ignore-submodules=all",row.base,"--",".",
      ...[".env*","*.pem","*.key","*.p12","*.pfx","*credentials*","*secret*","auth.json","config.toml",
        ".npmrc",".netrc",".codex/**",".ssh/**",".aws/**",".config/**","id_rsa*","id_ed25519*"]
        .map(name=>":(exclude,glob,icase)**/"+name)];
    const diff = redactSecrets(git(dir,["diff",...args],index));
    const check = git(dir,["diff","--check",...args],index);
    return {diff:diff.slice(0,48000)+(diff.length>48000?"\n[Preview truncated]":""),
      check:"git diff --check · "+(check || "Passed")};
  } finally {
    rmSync(/* turbopackIgnore: true */ temp,{recursive:true,force:true});
  }
}

export function finishWorktree(db,taskId,state,checks="") {
  const row = db.prepare("SELECT * FROM resident_worktrees WHERE taskId=?").get(taskId);
  if (!row) return;
  let result;
  try {
    result = review(row);
  } catch {
    result = {diff:"Preview unavailable. Inspect the task worktree locally.",check:"Git check unavailable"};
  }
  db.prepare("UPDATE resident_worktrees SET state=?,diff=?,checks=? WHERE taskId=?")
    .run(state,result.diff,[result.check,redactSecrets(checks)].filter(Boolean).join("\n").slice(0,4000),taskId);
}
