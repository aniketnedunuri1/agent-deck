// The portable task remains authoritative. Only this worker can supply a
// native thread ID. No client or outbound assignment can select one.
import { createHash } from "node:crypto";
import { hostname } from "node:os";
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync } from "node:fs";
import path from "node:path";
import { parse } from "smol-toml";
import { projectTrustRoot } from "./resident-worktree.mjs";
import { nativeCredentials } from "./resident-codex.mjs";

const digest = value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const restart = "Native session changed or interrupted. Review the checkpoint and start a fresh thread.";

export function installThreads(db) {
  if (db.prepare("SELECT 1 FROM pragma_table_info('turns') WHERE name='runner'").get()) return;
  db.exec(`ALTER TABLE turns ADD COLUMN runner TEXT NOT NULL DEFAULT 'exec';
    ALTER TABLE turns ADD COLUMN accountKey TEXT;
    CREATE TABLE native_sessions(
      taskId TEXT PRIMARY KEY REFERENCES tasks(id), threadId TEXT UNIQUE,
      binding TEXT, model TEXT, state TEXT NOT NULL, revision INTEGER NOT NULL
    )`);
}

export function nativeState(db,taskId) {
  const row=db.prepare("SELECT state,revision,model,binding LIKE 'mac:%' AS mac,binding LIKE 'mac:direct:%' AS direct,binding LIKE 'mac:%tools:%' AS desktop FROM native_sessions WHERE taskId=? AND state!='reset'").get(taskId);
  if (!row) return null;
  const {mac,direct,desktop,...session}=row;
  return mac ? {...session,mac:true,...(direct && {direct:true}),...(desktop && {desktop:true})} : session;
}

export function resetNative(db,taskId,revision) {
  if (db.prepare("SELECT 1 FROM turns WHERE taskId=? AND status IN ('running','queued')").get(taskId)) {
    throw Error("Stop or finish pending turns before starting a new thread.");
  }
  if (!Number.isSafeInteger(revision) || !db.prepare(`UPDATE native_sessions
    SET state='reset',binding=NULL,threadId=NULL,revision=revision+1
    WHERE taskId=? AND revision=? AND state!='reset'`).run(taskId,revision).changes) {
    throw Error("Native thread changed. Refresh the task.");
  }
}

// Only a non-secret account identifier enters the queue. Token refresh
// does not invalidate the task. The server identity is also checked on resume.
export function accountKey() {
  return digest(nativeCredentials().chatgptAccountId);
}

export function checkNative(db,taskId,key) {
  const session=nativeState(db,taskId);
  if (session?.state==="blocked") throw Error(restart);
  if (!key || accountKey()!==key) throw Error("Codex account changed. Review the account before sending again.");
  return session;
}

export function blockNative(db,taskId) {
  db.prepare(`UPDATE native_sessions SET state='blocked',revision=revision+1
    WHERE taskId=? AND state='ready'`).run(taskId);
}

// App Server writes this marker when starting a workspace-write thread.
// Move only its single, task-related entry out of the configuration search
// path before restarting the process. Never grant trust from a previous run.
function isolateTrustMarker(home,cwd) {
  const file = path.join(home,".codex","config.toml");
  const stat = lstatSync(/* turbopackIgnore: true */ file,{throwIfNoEntry:false});
  if (!stat) return;
  const invalid = "Unexpected config.toml in the private native session directory. Check the task configuration before retrying.";
  if (!stat.isFile() || stat.nlink!==1 || stat.size>16384) throw Error(invalid);
  try {
    const data = readFileSync(/* turbopackIgnore: true */ file);
    const config = parse(data.toString("utf8"));
    const [dir] = Object.keys(config.projects ?? {});
    if (!dir || JSON.stringify(config)!==JSON.stringify({projects:{[dir]:{trust_level:"trusted"}}}) ||
        (dir!==cwd && dir!==projectTrustRoot(cwd))) throw Error();
    // Only replace an identical backup, never follow an existing link.
    const backup = path.join(home,"project-trust-"+createHash("sha256").update(data).digest("hex")+".toml");
    const prev = lstatSync(/* turbopackIgnore: true */ backup,{throwIfNoEntry:false});
    if (prev && (!prev.isFile() || prev.size!==stat.size ||
        !readFileSync(/* turbopackIgnore: true */ backup).equals(data))) throw Error();
    renameSync(/* turbopackIgnore: true */ file,backup);
  } catch {
    // Parser diagnostics can contain secrets.
    throw Error(invalid);
  }
}

export function nativeSession(db,root,project,{turn,agent,verifyLaunch}) {
  const {taskId} = turn;
  const {accountKey:key,resolvedModel} = db.prepare("SELECT accountKey,resolvedModel FROM turns WHERE id=?").get(turn.id);
  checkNative(db,taskId,key);
  const base = realpathSync(/* turbopackIgnore: true */ root);
  const home = path.join(base,"native",digest([taskId,key]));
  if (home.startsWith(agent.folder+path.sep) || agent.folder===home) throw Error("Keep session state outside the workspace.");
  for (const dir of [path.dirname(home),home,path.join(home,".codex")]) {
    mkdirSync(/* turbopackIgnore: true */ dir,{recursive:true,mode:0o700});
    if (realpathSync(/* turbopackIgnore: true */ dir)!==dir) throw Error("Invalid native session directory.");
  }
  for (const name of ["auth.json","hooks.json","rules"]) {
    if (lstatSync(/* turbopackIgnore: true */ path.join(home,".codex",name),{throwIfNoEntry:false})) {
      throw Error("Unexpected configuration in the private native session directory.");
    }
  }
  isolateTrustMarker(home,agent.folder);
  const saved = db.prepare("SELECT * FROM native_sessions WHERE taskId=?").get(taskId);
  let binding;
  return {
    home,
    // An unpinned profile still has to resume or retry the original model.
    model: resolvedModel || (saved?.threadId ? saved.model : null),
    selectModel(model) {
      verifyLaunch();
      if ((turn.model && turn.model!==model) || (resolvedModel && resolvedModel!==model) ||
          (saved?.threadId && saved.model!==model)) throw Error(restart);
      db.prepare("UPDATE turns SET resolvedModel=? WHERE id=? AND status='running'").run(model,turn.id);
    },
    credentials() {
      verifyLaunch();
      const credentials = nativeCredentials();
      if (digest(credentials.chatgptAccountId)!==key) throw Error("Codex account changed.");
      return credentials;
    },
    open({email,workspaceName,userId,cwd,profile,approval}) {
      verifyLaunch();
      if (!email) throw Error("Cannot verify native ChatGPT account.");
      // Final cwd may be the task's private snapshot. Bind the exact selected
      // profile and approval mode after workspace selection. An older digest
      // cannot prove either and must use the explicit checkpoint handoff.
      const mode=turn.permissions.mac ? "mac:"+(turn.permissions.direct ? "direct:" : "")+
        (turn.permissions.desktop ? "tools:" : "") : "";
      binding = mode + digest(["workspace-v2",hostname(),home,key,email,workspaceName,userId,turn.agent,taskId,
        project,agent.folder,cwd,turn.provider,turn.runner,turn.model,turn.permissions,
        agent.accessPolicy,profile,approval]);
      if (saved?.threadId && saved.binding!==binding) throw Error(restart);
      return saved?.threadId ?? null;
    },
    bind(id,model) {
      verifyLaunch();
      if (!binding || typeof id!=="string" || !/^[\w-]{1,128}$/.test(id) ||
          (saved?.threadId && (saved.threadId!==id || saved.model!==model))) throw Error(restart);
      db.prepare(`INSERT INTO native_sessions VALUES(?,?,?,?,'ready',1)
        ON CONFLICT(taskId) DO UPDATE SET threadId=excluded.threadId,binding=excluded.binding,model=excluded.model,
        state='ready',revision=revision+1`).run(taskId,id,binding,model);
    },
  };
}
