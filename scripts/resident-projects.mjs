import { invalidateSessions } from "./resident-sessions.mjs";
import { realpathSync, statSync } from "node:fs";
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
      const folder = realpathSync(/* turbopackIgnore: true */ requested);
      if (agent.projects.includes(folder)) return folder;
    } catch { /* A removed project falls back to the primary view only. */ }
  }
  return agent.folder;
}

export function grantProject(db,agent,folder,dataDir) {
  if (!path.isAbsolute(folder) || !statSync(/* turbopackIgnore: true */ folder,{throwIfNoEntry:false})?.isDirectory()) {
    throw Error("Select an existing absolute project directory.");
  }
  const canonical = realpathSync(/* turbopackIgnore: true */ folder);
  const root = realpathSync(/* turbopackIgnore: true */ dataDir);
  if (canonical===root || canonical.startsWith(root+path.sep) ||
      root.startsWith(canonical+path.sep) || canonical===path.parse(canonical).root) {
    throw Error("Choose a project outside Agent Deck state.");
  }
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
