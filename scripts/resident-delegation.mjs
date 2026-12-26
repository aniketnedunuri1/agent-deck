import { randomUUID } from "node:crypto";
import { routePrompt } from "./resident-routing.mjs";
import { changeTask, projectFor, taskForSend } from "./resident-tasks.mjs";

// Link attempts, not answers. A follow-up in the helper's task stays private
// to that conversation. Only explicit retries extend the original link.
export function installDelegation(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS delegations(
      turnId TEXT PRIMARY KEY REFERENCES turns(id),
      parentTaskId TEXT NOT NULL REFERENCES tasks(id),
      childTaskId TEXT NOT NULL REFERENCES tasks(id),
      requestId TEXT
    );
    CREATE INDEX IF NOT EXISTS delegationParent ON delegations(parentTaskId);
    CREATE INDEX IF NOT EXISTS delegationChild ON delegations(childTaskId);
    CREATE INDEX IF NOT EXISTS delegationRequest ON delegations(requestId);
  `);
}

export function delegationsFor(db, thread, project) {
  return db.prepare(`WITH mine AS (SELECT id FROM tasks WHERE thread=? AND project=?)
    SELECT p.thread AS parentThread,d.parentTaskId,c.thread AS childThread,d.childTaskId,
      d.turnId,t.status,t.activity,
      json_extract(a.profile,'$.folder')=p.project AND json_extract(b.profile,'$.folder')=c.project AS available
    FROM delegations d JOIN turns t ON t.id=d.turnId
    JOIN tasks p ON p.id=d.parentTaskId JOIN tasks c ON c.id=d.childTaskId
    JOIN agents a ON a.id=p.thread JOIN agents b ON b.id=c.thread
    WHERE (d.parentTaskId IN mine OR d.childTaskId IN mine) AND c.project=p.project
      AND d.rowid=(SELECT max(rowid) FROM delegations WHERE childTaskId=d.childTaskId)
    ORDER BY d.rowid`).all(thread,project).map(row=>({...row,available:!!row.available}));
}

export function hasPendingDelegation(db, thread) {
  return !!db.prepare(`SELECT 1 FROM delegations d JOIN turns t ON t.id=d.turnId
    JOIN tasks p ON p.id=d.parentTaskId WHERE p.thread=? AND t.status IN ('queued','running') LIMIT 1`).get(thread);
}

function checkCapacity(db, parentTaskId, helpers) {
  const pending = db.prepare(`SELECT t.agent FROM delegations d JOIN turns t ON t.id=d.turnId
    WHERE d.parentTaskId=? AND t.status IN ('queued','running')`).all(parentTaskId);
  if (pending.length + helpers.length > 3) throw new Error("Keep at most three pending delegations per task.");
  if (pending.some(row=>helpers.includes(row.agent))) throw new Error("That helper already has a pending delegation for this task.");
}

function link(db, parentTaskId, childTaskId, request, requestId = null) {
  db.prepare(`INSERT INTO delegations(turnId,parentTaskId,childTaskId,requestId)
    VALUES((SELECT id FROM turns WHERE request=? AND taskId=?),?,?,?)`)
    .run(request,childTaskId,parentTaskId,childTaskId,requestId);
}

// Called inside the same transaction as enqueue. A retry must obey today's
// cap even if its stopped predecessor freed a slot for another request.
export function linkRetry(db, turn, request) {
  const parent = db.prepare(`SELECT p.id,p.thread,p.project FROM delegations d JOIN tasks p ON p.id=d.parentTaskId
    WHERE d.turnId=?`).get(turn.id);
  if (!parent) return;
  if (projectFor(db,parent.thread) !== parent.project) throw new Error("Return the parent agent to the original project before retrying.");
  checkCapacity(db,parent.id,[turn.agent]);
  link(db,parent.id,turn.taskId,request);
}

export function delegate(db, body, now, {enqueue, field, check}) {
  const thread = field(body.thread,"agent",64,true);
  const taskId = taskForSend(db,thread,field(body.taskId,"task",64,true));
  const prompt = field(body.prompt,"brief",16_000,true);
  const {requestId,expectedRoutes:routes} = body;
  check(typeof requestId === "string" && /^[\w-]{8,100}$/.test(requestId),"Missing or invalid request ID.");
  check(db.prepare("SELECT 1 FROM agents WHERE id=?").get(thread),"Delegate from a direct task.");
  check(!db.prepare("SELECT 1 FROM delegations WHERE childTaskId=?").get(taskId),"Delegated tasks cannot delegate again.");
  check(Array.isArray(routes) && routes.length >= 1 && routes.length <= 3,"Choose 1–3 helpers.");
  const helpers = routes.map(route=>field(route?.id,"helper",64,true));
  check(!helpers.includes(thread) && new Set(helpers).size === helpers.length,"Choose distinct helpers other than the parent agent.");
  check(!routePrompt(routes[0],prompt).local,"Send status lookups directly to a task.");

  const prior = db.prepare(`SELECT d.parentTaskId,t.prompt,t.agent,t.provider,t.model
    FROM delegations d JOIN turns t ON t.id=d.turnId WHERE d.requestId=? ORDER BY d.rowid`).all(requestId);
  if (prior.length) {
    check(prior.length === routes.length && prior.every((row,i)=>row.parentTaskId===taskId && row.prompt===prompt &&
      row.agent===routes[i].id && row.provider===routes[i].provider && row.model===routes[i].model),
      "Delegation request ID was already used.");
    return thread;
  }

  checkCapacity(db,taskId,helpers);
  const project = projectFor(db,thread);
  for (const [i,helper] of helpers.entries()) {
    check(db.prepare("SELECT 1 FROM agents WHERE id=? AND json_extract(profile,'$.folder')=?").get(helper,project),
      "Choose a helper in this workspace.");
    const title = "Delegated · " + prompt.replace(/\s+/g," ").slice(0,52) + " · " + randomUUID().slice(0,8);
    const child = changeTask(db,{action:"newTask",thread:helper,title},field);
    const request = "delegate:" + requestId + ":" + i;
    enqueue(db,helper,[helper],prompt,"user",now,request,child,{expectedRoutes:[routes[i]],reasoning:"auto"});
    link(db,taskId,child,request,requestId);
  }
  return thread;
}
