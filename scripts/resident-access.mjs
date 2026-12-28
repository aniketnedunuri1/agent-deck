// Keep a tombstone on removal so a new grant cannot revive an old retry.
import { revokeWrites } from "./resident-approvals.mjs";

export function installAccess(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS resident_access(
    agent TEXT REFERENCES agents(id),folder TEXT,revision INTEGER NOT NULL,
    files TEXT,internet INTEGER NOT NULL,verify INTEGER NOT NULL,PRIMARY KEY(agent,folder))`);
}

export function folderAccess(db,id,folder,permissions) {
  const row=db.prepare("SELECT * FROM resident_access WHERE agent=? AND folder=?").get(id,folder);
  const files=permissions.files==="write" && row?.files!=="read" ? "write" : "read";
  return {folder,files,internet:!!row?.internet,verify:files==="write" && !!row?.verify,revision:row?.revision ?? 0};
}

function store(db,id,{folder,files,internet,verify}) {
  db.prepare(`INSERT INTO resident_access VALUES(?,?,1,?,?,?)
    ON CONFLICT(agent,folder) DO UPDATE SET revision=revision+1,files=excluded.files,
      internet=excluded.internet,verify=excluded.verify`).run(id,folder,files,Number(internet),Number(verify));
}

export function forgetAccess(db,id,folder) {
  store(db,id,{folder,files:null,internet:false,verify:false});
}

export function setAccess(db,agent,next,now) {
  const {id,permissions}=agent;
  const {folder,files,internet,verify,revision}=next;
  if (!["read","write"].includes(files) || (files==="write" && permissions.files!=="write") ||
      typeof internet!=="boolean" || typeof verify!=="boolean" || (verify && files!=="write"))
    throw Error("Review the agent and folder permissions.");
  const prev=folderAccess(db,id,folder,permissions);
  if (prev.revision!==revision) throw Error("Folder permissions changed. Reload and review.");
  if (prev.files===files && prev.internet===internet && prev.verify===verify) return;
  if (db.prepare("SELECT 1 FROM workspace_locks WHERE project=? AND expires>?").get(folder,now))
    throw Error("Wait for the workspace operation to finish.");
  if (prev.files!==files) revokeWrites(db,id,folder);
  store(db,id,next);
  db.prepare(`UPDATE turns SET cancelled=1,activity='Folder permissions changed',
    status=CASE WHEN status='queued' THEN 'stopped' ELSE status END
    WHERE status IN ('queued','running') AND taskId IN
    (SELECT id FROM tasks WHERE thread=? AND project=?)`).run(id,folder);
  db.prepare(`UPDATE resident_branches SET tested=NULL,review=NULL WHERE taskId IN
    (SELECT id FROM tasks WHERE thread=? AND project=?)`).run(id,folder);
  db.prepare(`UPDATE native_sessions SET state='blocked',revision=revision+1
    WHERE state='ready' AND taskId IN (SELECT id FROM tasks WHERE thread=? AND project=?)`).run(id,folder);
}
