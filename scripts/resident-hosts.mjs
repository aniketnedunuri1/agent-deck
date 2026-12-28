// Queue-side bindings. Paths in this database refer only to the existing
// server catalog. A paired Mac receives opaque project IDs, never a cwd.
import { createHash, randomBytes, randomUUID } from "node:crypto";

export const leaseMs=20_000;
export const enabled=()=>process.env.DECK_HOST_ROUTING==="1";
const digest=token=>createHash("sha256").update(token).digest("hex");

export function installHosts(db) {
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='task_routes'").get()) return;
  db.exec(`
    CREATE TABLE logical_projects(folder TEXT PRIMARY KEY, projectId TEXT UNIQUE NOT NULL);
    CREATE TABLE mac_devices(device TEXT PRIMARY KEY, digest TEXT UNIQUE, grants TEXT NOT NULL,
      capabilities TEXT NOT NULL DEFAULT '[]', revoked INTEGER NOT NULL DEFAULT 0);
    CREATE UNIQUE INDEX paired ON mac_devices(revoked) WHERE revoked=0;
    CREATE TABLE host_sessions(owner TEXT PRIMARY KEY, device TEXT NOT NULL, seen INTEGER NOT NULL,
      sequence INTEGER NOT NULL, lastBatch INTEGER NOT NULL);
    CREATE TABLE task_routes(taskId TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
      projectId TEXT NOT NULL, execution TEXT NOT NULL, device TEXT NOT NULL, revision INTEGER NOT NULL);
    CREATE TABLE turn_routes(turnId TEXT PRIMARY KEY REFERENCES turns(id) ON DELETE CASCADE,
      projectId TEXT NOT NULL, execution TEXT NOT NULL, device TEXT NOT NULL, revision INTEGER NOT NULL,
      attempt TEXT, owner TEXT, protocol INTEGER, reconcile INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX held_projects ON turn_routes(projectId) WHERE reconcile=1;
    CREATE TABLE creation_requests(request TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, thread TEXT NOT NULL);
    CREATE TRIGGER require_routed_claim BEFORE UPDATE OF status ON turns
      WHEN new.status='running' AND old.status='queued' AND EXISTS (
        SELECT 1 FROM turn_routes r WHERE r.turnId=new.id AND
          ((r.execution='local' AND r.attempt IS NULL) OR
           EXISTS (SELECT 1 FROM turn_routes h WHERE h.projectId=r.projectId AND h.reconcile=1)))
      BEGIN SELECT RAISE(ABORT,'Requires the routed worker or reconciliation'); END;
    CREATE TRIGGER project_binding AFTER INSERT ON tasks BEGIN
      INSERT OR IGNORE INTO logical_projects VALUES(new.project,lower(hex(randomblob(16))));
      INSERT INTO task_routes SELECT new.id,projectId,
        coalesce((SELECT json_extract(profile,'$.execution') FROM agents WHERE id=new.thread),'cloud'),
        coalesce((SELECT json_extract(profile,'$.device') FROM agents WHERE id=new.thread),'cloud'),1
        FROM logical_projects WHERE folder=new.project;
    END;
    CREATE TRIGGER turn_binding AFTER INSERT ON turns BEGIN
      INSERT INTO turn_routes(turnId,projectId,execution,device,revision)
        SELECT new.id,projectId,execution,device,revision FROM task_routes WHERE taskId=new.taskId;
    END;
    INSERT INTO logical_projects SELECT project,lower(hex(randomblob(16))) FROM tasks GROUP BY project;
    INSERT INTO task_routes SELECT k.id,p.projectId,'cloud','cloud',1
      FROM tasks k JOIN logical_projects p ON p.folder=k.project;
    INSERT INTO turn_routes(turnId,projectId,execution,device,revision)
      SELECT t.id,r.projectId,'cloud','cloud',1 FROM turns t JOIN task_routes r ON r.taskId=t.taskId;
  `);
}

export function preference(db,execution="cloud") {
  if (execution==="cloud") return {execution,device:"cloud"};
  const mac=db.prepare("SELECT device FROM mac_devices WHERE revoked=0").get();
  if (execution!=="local" || !enabled() || !mac) throw Error("Pair a Mac before choosing Local.");
  return {execution,device:mac.device};
}

export function binding(db,id) {
  return db.prepare("SELECT execution,device,projectId,revision AS routeRevision FROM task_routes WHERE taskId=?").get(id);
}

export function checkBinding(db,id,options,retry) {
  const route=binding(db,id);
  if (!route || (route.routeRevision>1 && options.action==="send" && options.routeRevision===undefined) ||
      (options.routeRevision!==undefined && options.routeRevision!==route.routeRevision) ||
      (options.execution!==undefined && options.execution!==route.execution) ||
      (retry && !db.prepare("SELECT 1 FROM turn_routes WHERE turnId=? AND revision=?").get(retry.id,route.routeRevision)))
    throw Error("Task location changed. Refresh before sending.");
  if (route.execution==="local") {
    if (!enabled() || !db.prepare(`SELECT 1 FROM mac_devices m,json_each(m.grants) g
      WHERE m.revoked=0 AND m.device=? AND g.value=?`).get(route.device,route.projectId))
      throw Error("This project needs access on the paired Mac.");
    if (options.permissions?.files==="write") {
      const {mac}=routingInfo(db,Date.now());
      if (mac?.online && !mac.capabilities.some(c=>c.projectId===route.projectId && c.provider==="codex" && c.files==="write"))
        throw Error("Mac edits require a write grant for this project. Send read-only or update the grant.");
    }
    if (options.useDefaultEdits) throw Error("Review edits on the Mac separately.");
  }
  if (db.prepare("SELECT 1 FROM turn_routes WHERE projectId=? AND reconcile=1").get(route.projectId))
    throw Error("Reconcile the interrupted write before sending.");
}

// Only callable by an operator with direct access to the server database.
// The credential is returned once and is never part of a dashboard response.
export function enroll(db,grants) {
  if (!enabled() || !Array.isArray(grants) || !grants.length ||
      !grants.every(id=>db.prepare("SELECT 1 FROM logical_projects WHERE projectId=?").get(id)))
    throw Error("Choose explicit project IDs from the catalog.");
  const token=randomBytes(32).toString("base64url"),device=randomUUID();
  db.prepare("INSERT INTO mac_devices(device,digest,grants) VALUES(?,?,?)").run(device,digest(token),JSON.stringify(grants));
  return {token,device};
}

export function interrupt(db,turn) {
  if (JSON.parse(turn.permissions || "{}")?.files==="write")
    db.prepare("UPDATE turn_routes SET reconcile=1 WHERE turnId=?").run(turn.id);
  db.prepare(`UPDATE turns SET status=CASE WHEN cancelled THEN 'stopped' ELSE 'failed' END,
    activity='',error='Worker interrupted. Check the workspace before retrying.' WHERE id=? AND status='running'`).run(turn.id);
}

export function expireMac(db,now) {
  for (const turn of db.prepare(`SELECT t.* FROM turns t JOIN turn_routes r ON r.turnId=t.id
    JOIN mac_devices m ON m.device=r.device LEFT JOIN host_sessions s ON s.owner=r.owner
    WHERE t.status='running' AND (m.revoked OR s.seen IS NULL OR s.seen<=?)`).all(now-leaseMs)) interrupt(db,turn);
}

export function macSession(db,poll,token,now) {
  if (!enabled() || poll.protocol!==2 || typeof token!=="string") return;
  const mac=db.prepare("SELECT * FROM mac_devices WHERE digest=? AND revoked=0").get(digest(token));
  if (!mac) return;
  const {owner,sequence,jobs,capabilities}=poll;
  const grants=JSON.parse(mac.grants);
  if (!Array.isArray(capabilities) || capabilities.length>256 ||
    !capabilities.every(c=>grants.includes(c?.projectId) && ["codex","claude"].includes(c.provider) &&
      (c.files==="read" || (c.files==="write" && c.provider==="codex")))) return;
  const session=db.prepare("SELECT * FROM host_sessions WHERE owner=?").get(owner);
  if (session) {
    if (session.device!==mac.device || session.seen<=now-leaseMs || sequence<=session.sequence) return;
  } else if (jobs.length || db.prepare("SELECT 1 FROM host_sessions WHERE device=? AND seen>?").get(mac.device,now-leaseMs)) return;
  db.prepare("INSERT OR REPLACE INTO host_sessions VALUES(?,?,?,?,?)").run(owner,mac.device,now,sequence,session?.lastBatch ?? 0);
  db.prepare("UPDATE mac_devices SET capabilities=? WHERE device=?").run(JSON.stringify(capabilities),mac.device);
  return {device:mac.device,lastBatch:session?.lastBatch ?? 0,capabilities};
}

export function routingInfo(db,now) {
  const mac=db.prepare(`SELECT device,grants,capabilities,
    (SELECT max(seen) FROM host_sessions s WHERE s.device=m.device) AS seen
    FROM mac_devices m WHERE revoked=0`).get();
  return {routing:enabled(),mac:mac && {device:mac.device,online:mac.seen>now-leaseMs,
    grants:JSON.parse(mac.grants),capabilities:JSON.parse(mac.capabilities)}};
}

// Filtering happens before LIMIT and inside the same immediate transaction
// as the claim. Legacy cloud turns never match a Mac, including on rollback.
export const eligibleHost=`
  AND EXISTS (SELECT 1 FROM turn_routes r JOIN task_routes k ON k.taskId=t.taskId
    WHERE r.turnId=t.id AND r.device=? AND r.revision=k.revision AND k.device=r.device AND k.projectId=r.projectId
    AND NOT EXISTS (SELECT 1 FROM transfers tr WHERE tr.projectId=r.projectId AND tr.active=1)
    AND NOT EXISTS (SELECT 1 FROM turn_routes h WHERE h.projectId=r.projectId AND h.reconcile=1)
    AND (r.execution='cloud' OR EXISTS (SELECT 1 FROM json_each(?) c
      WHERE json_extract(c.value,'$.projectId')=r.projectId AND json_extract(c.value,'$.provider')=t.provider
      AND (json_extract(t.permissions,'$.files')='read' OR json_extract(c.value,'$.files')='write'))))`;
