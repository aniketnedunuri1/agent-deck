// The grant ID identifies a particular decision. A later grant to the same
// folder must never revive queued work that referenced a revoked decision.
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { repositoryIdentity } from "./resident-worktree.mjs";
import { capture } from "./resident-delivery.mjs";
import { authorizeSend, sessionControl } from "./resident-sessions.mjs";
import { taskForSend } from "./resident-tasks.mjs";

export function installApprovals(db) {
  if (db.prepare("SELECT 1 FROM pragma_table_info('turns') WHERE name='writeGrant'").get()) return;
  db.exec(`ALTER TABLE turns ADD COLUMN writeGrant TEXT;
    CREATE TABLE write_grants(
      agent TEXT REFERENCES agents(id), project TEXT, id TEXT UNIQUE NOT NULL,
      repository TEXT NOT NULL, account TEXT NOT NULL, permissions TEXT NOT NULL,
      PRIMARY KEY(agent,project)
    );
    CREATE TABLE command_reviews(
      id TEXT PRIMARY KEY, turnId TEXT UNIQUE NOT NULL REFERENCES turns(id),
      command TEXT NOT NULL, cwd TEXT NOT NULL, expires INTEGER NOT NULL,
      revision INTEGER NOT NULL, allowed INTEGER
    );`);
}

function grant(db,agent,project) {
  return db.prepare("SELECT * FROM write_grants WHERE agent=? AND project=?").get(agent,project);
}

export function activeGrant(db,agent,project,accountKey) {
  const row=grant(db,agent,project);
  if (!row) return null;
  try {
    if (row.account===accountKey() && row.repository===repositoryIdentity(project)) return row.id;
  } catch { /* An inaccessible account or replaced repository needs review. */ }
  return null;
}

export function revokeWrites(db,agent,project,expected) {
  const row=grant(db,agent,project);
  if (expected!==undefined && (!row || row.id!==expected)) throw Error("Workspace approval changed. Reload the project.");
  // Single-turn workspaces may have pending delivery even without a grant.
  db.prepare(`UPDATE resident_branches SET review=NULL WHERE taskId IN
    (SELECT id FROM tasks WHERE thread=? AND project=?)`).run(agent,project);
  if (!row) return;
  db.prepare("DELETE FROM write_grants WHERE id=?").run(row.id);
  db.prepare(`UPDATE turns SET cancelled=1,activity='Workspace approval revoked',
    status=CASE WHEN status='queued' THEN 'stopped' ELSE status END
    WHERE writeGrant=? AND status IN ('queued','running')`).run(row.id);
}

export function rememberWrites(db,agent,project,account,scope) {
  if (!account || scope.files!=="write") throw Error("Choose a native workspace write.");
  const repository=repositoryIdentity(project);
  const row=grant(db,agent,project);
  if (row && row.repository===repository && row.account===account) throw Error("Already approved. Reload the project.");
  revokeWrites(db,agent,project);
  const id=randomUUID();
  db.prepare("INSERT INTO write_grants VALUES(?,?,?,?,?,?)")
    .run(agent,project,id,repository,account,JSON.stringify(scope));
  db.prepare("INSERT INTO folder_limits VALUES(?)").run(id);
  return id;
}

export function checkWrite(db,agent,project,id,account,scope) {
  const row=grant(db,agent,project);
  if (!row || row.id!==id || row.account!==account || row.permissions!==JSON.stringify(scope) ||
      row.repository!==repositoryIdentity(project)) throw Error("Workspace approval changed. Review the project before sending.");
}

export function pendingCommands(db,thread,project,now) {
  return db.prepare(`SELECT r.id,t.taskId,r.command,r.cwd,r.expires,
    json_extract(t.permissions,'$.desktop') IS NOT NULL AS tool FROM command_reviews r
    JOIN turns t ON t.id=r.turnId JOIN tasks k ON k.id=t.taskId
    WHERE t.thread=? AND k.project=? AND t.status='running' AND t.cancelled=0
      AND r.allowed IS NULL AND r.expires>? ORDER BY r.expires`).all(thread,project,now).map(({tool,...r})=>tool ? {...r,tool:true} : r);
}

export function decideCommand(db,body,now) {
  const {thread,taskId,project,id,allow}=body;
  if (typeof allow!=="boolean" || !taskId || !project || !id) throw Error("Choose a pending command.");
  taskForSend(db,thread,taskId,project);
  const revision=authorizeSend(db,taskId,now,body);
  if (!db.prepare(`UPDATE command_reviews SET allowed=? WHERE id=? AND allowed IS NULL AND expires>?
    AND revision=? AND turnId IN (SELECT id FROM turns WHERE thread=? AND taskId=? AND status='running'
      AND cancelled=0 AND controllerRevision IS ?)`)
    .run(Number(allow),id,now,body.controlRevision ?? 0,thread,taskId,revision).changes) {
    throw Error("Approval expired or already resolved.");
  }
  return taskId;
}

// One pending RPC per turn. No decision survives cancellation, takeover,
// lease expiry, a dead CLI or a worker restart. Never store a reusable rule.
export async function requestCommand(db,input,{command,cwd,signal},now,tool=false) {
  const {turn,verifyLaunch}=input;
  verifyLaunch();
  signal.throwIfAborted();
  const id=randomUUID(), expires=now()+180_000;
  const {revision}=sessionControl(db,turn.taskId,now());
  const live=()=>{
    const control=sessionControl(db,turn.taskId,now());
    return control.revision===revision && ["agent","operator"].includes(control.state) &&
      db.prepare(`SELECT 1 FROM turns WHERE id=? AND status='running' AND cancelled=0 AND controllerRevision IS ?`)
        .get(turn.id,control.state==="agent" ? null : revision);
  };
  if (cwd!==input.agent.folder || !live()) return false;
  // A command string alone does not bind the script it invokes. Invalidate
  // consent if the reviewable files change while the inbox is open.
  const workspace=db.prepare("SELECT base FROM resident_worktrees WHERE taskId=? AND path=?").get(turn.taskId,cwd);
  if (tool ? !turn.permissions.desktop : !workspace) return false;
  function currentTree() {
    if (tool) return "tool";
    try { return capture(cwd,workspace.base).tree; }
    catch { input.onActivity("Command denied because workspace contents could not be verified"); }
  }
  const tree=currentTree();
  if (!tree) return false;
  db.prepare("INSERT INTO command_reviews VALUES(?,?,?,?,?,?,NULL)").run(id,turn.id,command,cwd,expires,revision);
  try {
    while (!signal.aborted && now()<expires && live()) {
      const row=db.prepare("SELECT allowed FROM command_reviews WHERE id=?").get(id);
      if (!row || row.allowed===0) return false;
      if (row.allowed===1) {
        verifyLaunch();
        if (currentTree()!==tree) {
          input.onActivity("Command denied because workspace contents changed");
          return false;
        }
        return !signal.aborted && now()<expires && !!live();
      }
      await sleep(250,undefined,{signal});
    }
    return false;
  } finally {
    db.prepare("DELETE FROM command_reviews WHERE id=?").run(id);
  }
}
