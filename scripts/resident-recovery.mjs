// Recovery never retries a prompt, changes a checkout, or resumes a different
// attempt. A lost lease still needs the host operator to verify process exit.
import { checkLocation } from "./resident-hosts.mjs";
import { taskForSend } from "./resident-tasks.mjs";
import { authorizeSend } from "./resident-sessions.mjs";

export function installRecovery(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS write_attempts(
      turnId TEXT PRIMARY KEY REFERENCES turns(id) ON DELETE CASCADE,
      workspace TEXT, settled INTEGER NOT NULL DEFAULT 0, changed INTEGER, head TEXT);
    CREATE VIEW IF NOT EXISTS write_blocks AS
      SELECT target.taskId AS blocked, t.taskId AS origin, h.turnId, h.attempt, h.execution,
        h.revision,h.device,h.projectId,t.status,t.createdAt,w.changed,w.head,
        coalesce(w.settled, t.durationMs IS NOT NULL) AS settled,
        CASE WHEN h.execution='cloud' THEN coalesce(w.workspace,prior.workspaceId) END AS workspace
      FROM turn_routes h JOIN turns t ON t.id=h.turnId
      JOIN task_routes target ON target.projectId=h.projectId
      JOIN tasks k ON k.id=target.taskId
      LEFT JOIN write_attempts w ON w.turnId=h.turnId
      LEFT JOIN task_checkouts prior ON prior.taskId=t.taskId
      LEFT JOIN task_checkouts next ON next.taskId=target.taskId
      WHERE h.reconcile=1 AND (
        target.taskId=t.taskId OR h.execution<>'cloud' OR target.execution<>'cloud'
        OR coalesce(w.workspace,prior.workspaceId) IS NULL
        OR coalesce(w.workspace,prior.workspaceId)=coalesce(next.workspaceId,target.taskId)
        OR NOT EXISTS(SELECT 1 FROM repository_grants g WHERE g.folder=k.project AND g.revoked=0)
      );
    DROP TRIGGER IF EXISTS require_routed_claim;
    CREATE TRIGGER require_routed_claim BEFORE UPDATE OF status ON turns
      WHEN new.status='running' AND old.status='queued' AND (
        EXISTS(SELECT 1 FROM turn_routes r WHERE r.turnId=new.id AND r.execution='local' AND r.attempt IS NULL)
        OR EXISTS(SELECT 1 FROM write_blocks WHERE blocked=new.taskId))
      BEGIN SELECT RAISE(ABORT,'Requires the routed worker or reconciliation'); END;`);
}

export function trackWrite(db,turn) {
  db.prepare("INSERT INTO write_attempts(turnId,workspace) VALUES(?,?)")
    .run(turn.id,turn.workspaceId ?? null);
}

// Only the final receipt from the authenticated, attempt-matched worker can
// prove a clean exit. A prior progress poll or a missing observation cannot.
export function holdWrite(db,turn,job) {
  const evidence=turn.protocol===2 && job.recovery;
  if (evidence?.state==="not-started") return;
  const {workspace}=db.prepare("SELECT workspace FROM write_attempts WHERE turnId=?").get(turn.id) ?? {};
  const valid=checkout=>checkout && typeof checkout.head==="string" && /^[a-f0-9]{40}$/.test(checkout.head) &&
    typeof checkout.branch==="string" && checkout.branch.length>0 && checkout.branch.length<=255 &&
    (!workspace || checkout.branch==="deck/task-"+workspace) &&
    Number.isSafeInteger(checkout.changed) && checkout.changed>=0;
  const before=evidence?.before, after=evidence?.after;
  const settled=evidence?.state==="stopped";
  if (settled && !workspace && evidence.unchanged===true && !before && !after) return;
  if (settled && valid(before) && valid(after) && before.clean===true && after.clean===true &&
      !before.changed && !after.changed && before.head===after.head && before.branch===after.branch) return;
  db.prepare("UPDATE write_attempts SET settled=?,changed=?,head=? WHERE turnId=?")
    .run(Number(settled),valid(after)?after.changed:null,valid(after)?after.head:null,turn.id);
  db.prepare("UPDATE turn_routes SET reconcile=1 WHERE turnId=?").run(turn.id);
}

export function reviewFor(db,taskId) {
  const row=db.prepare(`SELECT * FROM write_blocks WHERE blocked=? ORDER BY origin=blocked DESC,createdAt LIMIT 1`).get(taskId);
  if (!row) return;
  if (row.origin!==taskId) return {other:true,host:row.execution};
  const queued=db.prepare(`SELECT count(*) AS n FROM write_blocks b JOIN turns t ON t.taskId=b.blocked
    WHERE b.turnId=? AND t.status='queued'`).get(row.turnId).n;
  return {turnId:row.turnId,host:row.execution,isolated:!!row.workspace,changed:row.changed,head:row.head,
    queued,attempt:row.settled ? row.attempt : null};
}

export function resumeWrite(db,body,now) {
  const {thread,taskId,project,turnId,attempt,routeRevision}=body;
  if (!thread || !taskId || !project || body.confirmed!==true || !attempt) throw Error("Review the stopped write first.");
  taskForSend(db,thread,taskId,project);
  authorizeSend(db,taskId,now,body);
  checkLocation(db,taskId,body);
  const current=reviewFor(db,taskId);
  if (current?.attempt!==attempt || current.turnId!==turnId || current.queued!==body.queued ||
      !db.prepare(`SELECT 1 FROM write_blocks b JOIN task_routes r ON r.taskId=b.origin
        WHERE b.turnId=? AND b.origin=? AND b.blocked=b.origin AND b.status IN ('failed','stopped')
        AND b.device=r.device AND b.projectId=r.projectId AND b.revision=r.revision AND r.revision=?
        AND NOT EXISTS (SELECT 1 FROM transfers WHERE projectId=r.projectId AND active=1)
        AND NOT EXISTS (SELECT 1 FROM write_blocks x JOIN turns t ON t.taskId=x.blocked
          WHERE x.turnId=b.turnId AND t.status='running')`).get(turnId,taskId,routeRevision))
    throw Error("The interrupted write or queue changed. Review it again.");
  db.prepare("UPDATE turn_routes SET reconcile=0 WHERE turnId=? AND attempt=? AND reconcile=1").run(turnId,attempt);
  return thread;
}
