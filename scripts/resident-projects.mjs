import { invalidateSessions } from "./resident-sessions.mjs";
import { mkdirSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

// Keep the existing primary folder authoritative on upgrade. Only explicit
// grants add secondary folders. Profile payloads cannot grant extra access.
export function installProjects(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS resident_projects(
    agent TEXT NOT NULL REFERENCES agents(id), folder TEXT NOT NULL,
    PRIMARY KEY(agent,folder)
  )`);
}

export function projectsFor(db,agent) {
  const extras = db.prepare("SELECT folder FROM resident_projects WHERE agent=? ORDER BY rowid").all(agent.id);
  return [agent.folder,...extras.map(row=>row.folder)];
}

export function selectedProject(agent,requested) {
  if (requested && agent.projects.includes(requested)) return requested;
  // The folder chooser can supply an alias such as /tmp on macOS.
  if (requested && path.isAbsolute(requested)) {
    try {
      const folder = realpathSync.native(/* turbopackIgnore: true */ requested);
      if (agent.projects.includes(folder)) return folder;
    } catch { /* A removed project falls back to the primary view only. */ }
  }
  return agent.folder;
}

// Check canonical paths at grant time and recheck stored paths at launch.
// Leave invalid legacy grants visible for revocation without deleting history.
function canonicalDirectory(folder) {
  if (!path.isAbsolute(folder) || !statSync(/* turbopackIgnore: true */ folder,{throwIfNoEntry:false})?.isDirectory()) {
    throw Error("Select an existing absolute project directory.");
  }
  return realpathSync.native(/* turbopackIgnore: true */ folder);
}

// Create one level at a time so an existing link cannot redirect the next mkdir.
export function managedWorkspace(dataDir,id) {
  let folder=canonicalDirectory(dataDir);
  for (const part of ["workspaces",id]) {
    if (!/^[a-z0-9_-]+$/i.test(part)) throw Error("Invalid workspace identifier.");
    folder=path.join(folder,part);
    try { mkdirSync(/* turbopackIgnore: true */ folder,{mode:0o700}); }
    catch (error) { if (error.code!=="EEXIST") throw error; }
    if (canonicalDirectory(folder)!==folder) throw Error("Invalid managed workspace directory.");
  }
  return folder;
}

const nested = (a,b)=>a.startsWith(b+path.sep) || b.startsWith(a+path.sep);

function validate(db,id,folder,dataDir,primary) {
  const root = canonicalDirectory(dataDir);
  const managed = primary && folder===path.join(root,"workspaces",id);
  if (folder===path.parse(folder).root || (!managed && (folder===root || nested(folder,root)))) {
    throw Error("Choose a project outside Agent Deck state.");
  }
  // Sharing a canonical project is intentional (e.g. Commando and Forge).
  // A parent grant, however, would include a separately scoped child project.
  const projects=db.prepare(`SELECT json_extract(profile,'$.folder') AS folder FROM agents
      WHERE json_extract(profile,'$.provider')='codex'
    UNION SELECT folder FROM resident_projects`).all();
  if (projects.some(other=>nested(folder,other.folder))) {
    throw Error("Approved folders overlap. Choose separate folders or revoke the nested approval.");
  }
}

export function validatePrimary(db,id,folder,dataDir) {
  if (canonicalDirectory(folder)!==folder) throw Error("Primary project changed. Choose the folder again.");
  validate(db,id,folder,dataDir,true);
}

export function checkProject(db,id,folder,dataDir) {
  if (canonicalDirectory(folder)!==folder) throw Error("Project changed. Choose the folder again.");
  const primary=db.prepare("SELECT json_extract(profile,'$.folder') AS folder FROM agents WHERE id=?").get(id);
  if (!primary || (primary.folder!==folder &&
      !db.prepare("SELECT 1 FROM resident_projects WHERE agent=? AND folder=?").get(id,folder))) {
    throw Error("Project unavailable or revoked. Review approved projects.");
  }
  validate(db,id,folder,dataDir,primary.folder===folder);
}

export function grantProject(db,agent,folder,dataDir) {
  const canonical = canonicalDirectory(folder);
  validate(db,agent.id,canonical,dataDir,false);
  if (canonical===agent.folder) throw Error("That folder is already the primary project.");
  db.prepare("INSERT OR IGNORE INTO resident_projects VALUES(?,?)").run(agent.id,canonical);
  return canonical;
}

export function revokeProject(db,id,folder) {
  // Use the stored path even if the directory was removed or replaced.
  if (!db.prepare("DELETE FROM resident_projects WHERE agent=? AND folder=?").run(id,folder).changes) {
    throw Error("Choose an approved secondary project.");
  }
  invalidateSessions(db,id,folder,Date.now());
  db.prepare(`UPDATE turns SET cancelled=1,activity='Plan project revoked',
    status=CASE WHEN status='queued' THEN 'stopped' ELSE status END
    WHERE status IN ('queued','running') AND id IN
    (SELECT s.turnId FROM plan_steps s JOIN tasks p ON p.id=s.parent
      WHERE p.thread=? AND p.project=?)`).run(id,folder);
  db.prepare(`UPDATE turns SET cancelled=1,activity='Parent project revoked',
    status=CASE WHEN status='queued' THEN 'stopped' ELSE status END
    WHERE status IN ('queued','running') AND taskId IN
    (SELECT f.childTaskId FROM forge_assignments f JOIN tasks p ON p.id=f.parentTaskId
      WHERE p.thread=? AND p.project=?)`).run(id,folder);
  db.prepare(`UPDATE turns SET cancelled=1,activity='Project revoked',
    status=CASE WHEN status='queued' THEN 'stopped' ELSE status END
    WHERE status IN ('queued','running') AND taskId IN
    (SELECT id FROM tasks WHERE thread=? AND project=?)`).run(id,folder);
  db.prepare(`UPDATE native_sessions SET state='blocked',revision=revision+1
    WHERE state='ready' AND taskId IN (SELECT id FROM tasks WHERE thread=? AND project=?)`).run(id,folder);
}
