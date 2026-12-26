// Changes share the queue's BEGIN IMMEDIATE transaction. Expiration removes
// authority, never the hold on agent work.
import { createHash } from "node:crypto";
import { sessionTitle, taskForSend } from "./resident-tasks.mjs";

const leaseMs = 30_000;
export class ControlConflict extends Error {}

export function installSessions(db) {
  if (db.prepare("SELECT 1 FROM pragma_table_info('turns') WHERE name='controllerRevision'").get()) return;
  db.exec(`
    ALTER TABLE turns ADD COLUMN controllerRevision INTEGER;
    ALTER TABLE turns ADD COLUMN dispatchOrder INTEGER;
    CREATE TABLE session_controls(
      taskId TEXT PRIMARY KEY REFERENCES tasks(id), revision INTEGER NOT NULL,
      owner TEXT, expires INTEGER, returnedAt INTEGER
    );
    CREATE TABLE session_events(
      taskId TEXT REFERENCES tasks(id), revision INTEGER, action TEXT, at INTEGER,
      PRIMARY KEY(taskId,revision)
    );
  `);
}

function identity(token) {
  return typeof token==="string" && /^[a-f0-9-]{36}$/.test(token)
    ? createHash("sha256").update(token).digest("hex") : null;
}

export function sessionControl(db,taskId,now,token) {
  const row=db.prepare("SELECT * FROM session_controls WHERE taskId=?").get(taskId);
  if (!row?.owner) return {state:"agent",revision:row?.revision ?? 0,returnedAt:row?.returnedAt ?? null,mine:false};
  const draining=db.prepare(`SELECT 1 FROM turns WHERE taskId=? AND status='running'
    AND controllerRevision IS NOT ?`).get(taskId,row.revision);
  return {revision:row.revision,mine:row.expires>now && row.owner===identity(token),
    state:row.expires<=now ? "expired" : draining ? "draining" : "operator"};
}

function verifyRevision(current,body) {
  if (current.revision!==(body.controlRevision ?? 0)) throw new ControlConflict("Session changed. Refresh before continuing.");
}

export function authorizeSend(db,taskId,now,body) {
  const current=sessionControl(db,taskId,now,body.controller);
  verifyRevision(current,body);
  if (current.state==="agent") return null;
  if (current.state!=="operator" || !current.mine) throw new ControlConflict("Wait for control of this session before sending.");
  return current.revision;
}

function record(db,id,revision,action,now) {
  db.prepare("INSERT INTO session_events VALUES(?,?,?,?)").run(id,revision,action,now);
}

export function invalidateSessions(db,thread,project,now) {
  const changed=db.prepare(`UPDATE session_controls SET owner=NULL,expires=NULL,revision=revision+1,
    returnedAt=NULL WHERE owner IS NOT NULL AND taskId IN
    (SELECT id FROM tasks WHERE thread=? AND project=?) RETURNING taskId,revision`).all(thread,project);
  for (const row of changed) record(db,row.taskId,row.revision,"revoked",now);
}

export function changeControl(db,body,now) {
  const {thread,taskId,project,action}=body;
  const owner=identity(body.controller);
  if (!owner || typeof taskId!=="string" || typeof project!=="string" || typeof thread!=="string" ||
      !db.prepare("SELECT 1 FROM agents WHERE id=?").get(thread)) throw Error("Select a direct task in an approved project.");
  taskForSend(db,thread,taskId,project);
  const current=sessionControl(db,taskId,now,body.controller);
  verifyRevision(current,body);
  const next=current.revision+1;
  if (action==="intervene") {
    if (!["agent","expired"].includes(current.state)) throw new ControlConflict("Another tab controls this session.");
    // A disconnected tab's unstarted sends cannot be run by its successor.
    db.prepare(`UPDATE turns SET status='stopped',cancelled=1,activity='Controller disconnected'
      WHERE taskId=? AND status='queued' AND controllerRevision IS NOT NULL`).run(taskId);
    db.prepare(`INSERT INTO session_controls(taskId,revision,owner,expires) VALUES(?,?,?,?)
      ON CONFLICT(taskId) DO UPDATE SET revision=excluded.revision,owner=excluded.owner,expires=excluded.expires`)
      .run(taskId,next,owner,now+leaseMs);
  } else {
    if (action==="resumeChat") {
      // Empty expired holds can be released in one explicit action. Never
      // dispatch or discard a message that arrived after the UI snapshot.
      if (current.state!=="expired" || db.prepare(
        "SELECT 1 FROM turns WHERE taskId=? AND status IN ('running','queued')"
      ).get(taskId)) throw new ControlConflict("Session changed. Review the task before resuming.");
    } else if (!current.mine) throw new ControlConflict("This tab no longer controls the session.");
    if (action==="renewControl") {
      db.prepare("UPDATE session_controls SET expires=? WHERE taskId=?").run(now+leaseMs,taskId);
      return taskId;
    }
    if (db.prepare(`SELECT 1 FROM turns WHERE taskId=? AND (status='running'
      OR (status='queued' AND controllerRevision IS NOT NULL))`).get(taskId)) {
      throw new ControlConflict("Finish or stop the current intervention turns before returning control.");
    }
    db.prepare("UPDATE session_controls SET revision=?,owner=NULL,expires=NULL,returnedAt=? WHERE taskId=?")
      .run(next,now,taskId);
  }
  record(db,taskId,next,action,now);
  return taskId;
}

// Exclude held work both as a candidate and as a FIFO predecessor. Running
// turns always keep their locks, including during takeover and lease expiry.
export const dispatchable = `WITH eligible AS (
  SELECT t.rowid AS position,t.* FROM turns t LEFT JOIN session_controls c ON c.taskId=t.taskId
  WHERE t.status='queued'
    AND NOT EXISTS (
      SELECT 1 FROM plan_steps s JOIN lead_plans p ON p.parent=s.parent
      JOIN tasks k ON k.id=p.parent JOIN agents lead ON lead.id=k.thread
      LEFT JOIN session_controls pc ON pc.taskId=p.parent
      WHERE s.turnId=t.id AND (p.state<>'active' OR lead.paused OR pc.owner IS NOT NULL
        OR EXISTS (SELECT 1 FROM plan_dependencies d JOIN turns prior ON prior.id=d.prerequisite
                   WHERE d.step=t.id AND prior.status<>'completed')))
    AND ((c.owner IS NULL AND t.controllerRevision IS NULL)
    OR (c.owner IS NOT NULL AND c.expires>? AND c.revision=t.controllerRevision))
)`;

// Never expose prompts, thread bindings, controller credentials or revoked tasks.
export function sessionRows(db,now) {
  const rows=db.prepare(`SELECT k.id AS taskId,
    ${sessionTitle} AS title,k.thread,k.project,k.general,k.pinned,k.archived,
    json_extract(a.profile,'$.name') AS owner,json_extract(a.profile,'$.provider') AS provider,
    a.paused, c.owner IS NOT NULL AS held,c.expires, n.state AS native,
    (SELECT CASE WHEN child.status='running' THEN 'running'
                 WHEN plan.state='paused' OR a.paused OR c.owner IS NOT NULL THEN 'paused'
                 ELSE 'queued' END
       FROM plan_steps step JOIN turns child ON child.id=step.turnId
       JOIN lead_plans plan ON plan.parent=step.parent
       WHERE step.parent=k.id AND child.status IN ('queued','running')
       ORDER BY child.status='running' DESC LIMIT 1) AS teamStatus,
    EXISTS(SELECT 1 FROM command_reviews r JOIN turns t ON t.id=r.turnId
      WHERE t.taskId=k.id AND t.status='running' AND t.cancelled=0 AND r.allowed IS NULL AND r.expires>?) AS reviewing,
    (SELECT max(createdAt) FROM turns WHERE taskId=k.id) AS updatedAt,
    (SELECT status FROM turns WHERE taskId=k.id AND local=0 ORDER BY
      CASE status WHEN 'running' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END,
      coalesce(dispatchOrder,rowid) DESC LIMIT 1) AS status
    FROM tasks k JOIN agents a ON k.thread=a.id
    LEFT JOIN session_controls c ON c.taskId=k.id
    LEFT JOIN native_sessions n ON n.taskId=k.id
    WHERE k.project=json_extract(a.profile,'$.folder') OR EXISTS
      (SELECT 1 FROM resident_projects p WHERE p.agent=a.id AND p.folder=k.project)
    ORDER BY updatedAt DESC,k.rowid DESC`).all(now);
  return rows.map(({paused,held,expires,native,reviewing,status,teamStatus,updatedAt,...row})=>({
    ...row,updatedAt:updatedAt ?? 0,
    control:!held ? "agent" : expires<=now ? "expired" : "operator",
    // A finished proposal is still active while the approved team works.
    status:reviewing ? "approval" : status==="running" || teamStatus==="running" ? "running" :
      native==="blocked" ? "blocked" : status==="queued" ? (paused ? "paused" : "queued") :
      teamStatus ?? status ?? "idle",
  }));
}
