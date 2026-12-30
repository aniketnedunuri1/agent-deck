import { sharedFacts, memoryCommand, checkSummary, checkMemory, reviseMemory, suppressMemory, recall, setAudience } from "./resident-memory.mjs";
import { routingContext } from "./resident-routing.mjs";
import { randomUUID } from "node:crypto";

// Direct tasks belong to one agent and canonical folder. The room's scope
// changes if any member changes folders. Keep these keys out of model context.
export function projectFor(db, thread, requested) {
  const agent = db.prepare("SELECT json_extract(profile,'$.folder') AS folder FROM agents WHERE id=?").get(thread);
  if (agent) {
    if (requested==null || requested===agent.folder) return agent.folder;
    if (typeof requested==="string" && db.prepare("SELECT 1 FROM resident_projects WHERE agent=? AND folder=?").get(thread,requested)) {
      return requested;
    }
    throw Error("Project unavailable or revoked. Review approved projects.");
  }
  if (requested!=null) throw Error("Groups use their members’ primary projects.");
  const members = db.prepare(`SELECT j.value AS id,json_extract(a.profile,'$.folder') AS folder
    FROM rooms r,json_each(r.members) j JOIN agents a ON a.id=j.value
    WHERE r.id=? ORDER BY j.key`).all(thread);
  if (!members.length) throw new Error("Agent or room not found.");
  return JSON.stringify(members);
}

export function ensureGeneral(db, thread, requested) {
  const project = projectFor(db,thread,requested);
  db.prepare(`INSERT INTO tasks(id,thread,project,title,general) VALUES(?,?,?,'General',1)
    ON CONFLICT(thread,project) WHERE general=1 DO NOTHING`).run(randomUUID(),thread,project);
}

// Called inside an immediate transaction. Recheck after acquiring the lock
// so concurrent worker and web startups can upgrade the same installation.
export function installTasks(db) {
  if (db.prepare("SELECT 1 FROM pragma_table_info('turns') WHERE name='taskId'").get()) return;
  db.exec(`
    CREATE TABLE tasks(
      id TEXT PRIMARY KEY, thread TEXT NOT NULL, project TEXT NOT NULL, general INTEGER NOT NULL DEFAULT 0,
      title TEXT NOT NULL, objective TEXT NOT NULL DEFAULT '', progress TEXT NOT NULL DEFAULT '',
      evidence TEXT NOT NULL DEFAULT '', decisions TEXT NOT NULL DEFAULT '', nextActions TEXT NOT NULL DEFAULT '',
      revision INTEGER NOT NULL DEFAULT 0
    );
    CREATE UNIQUE INDEX generalTask ON tasks(thread,project) WHERE general=1;
    CREATE INDEX projectTasks ON tasks(thread,project);
    ALTER TABLE turns ADD COLUMN taskId TEXT REFERENCES tasks(id);
    CREATE INDEX taskHistory ON turns(taskId,status);
    CREATE TABLE facts(
      id TEXT PRIMARY KEY, sourceTurnId TEXT NOT NULL REFERENCES turns(id),
      text TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX factSources ON facts(sourceTurnId);
  `);
  // Older turns recorded no folder. Preserve their conversation together
  // under the profile(s) configured at upgrade, without rewriting answers.
  for (const {id} of db.prepare("SELECT id FROM agents UNION ALL SELECT id FROM rooms").all()) {
    ensureGeneral(db,id);
  }
  db.exec(`UPDATE turns SET taskId=(SELECT id FROM tasks WHERE thread=turns.thread AND general=1)`);
}

const taskFields = `id,thread,title,objective,progress,evidence,decisions,nextActions,revision,reasoning,
  (SELECT t.id FROM turns t WHERE t.taskId=tasks.id AND t.status='completed' AND t.local=0
   ORDER BY coalesce(t.dispatchOrder,t.rowid) DESC LIMIT 1) AS latestTurnId`;

export function tasksFor(db, thread, project) {
  return db.prepare(`SELECT ${taskFields},pinned,archived FROM tasks WHERE thread=? AND project=?
    ORDER BY general DESC,rowid`).all(thread,project);
}

// The source turn is immutable, so a correction cannot change a fact's scope.
export function factsFor(db, thread, project) {
  // Start with indexed project tasks. A facts-first scan for rowid order
  // otherwise visits every other project on each chat refresh.
  return db.prepare(`SELECT f.id,s.fact IS NOT NULL AS summary,t.thread,f.sourceTurnId,f.text,f.revision,g.audience,t.createdAt,g.updated
    FROM tasks k CROSS JOIN turns t ON t.taskId=k.id CROSS JOIN facts f ON f.sourceTurnId=t.id
    LEFT JOIN completion_summaries s ON s.fact=f.id LEFT JOIN memory_grants g ON g.fact=f.id
    WHERE k.thread=? AND t.thread=k.thread AND t.agent=t.thread AND k.project=? ORDER BY f.rowid`).all(thread,project);
}

export function localMemoryAnswer(db,thread,project,id,prompt) {
  const facts=/^\/tasks$/i.test(prompt) ? [] : factsFor(db,thread,project);
  return memoryCommand(db,thread,project,id,prompt,facts);
}

export function taskForSend(db, thread, taskId, requested) {
  const project = projectFor(db,thread,requested);
  const task = taskId === undefined
    ? db.prepare("SELECT id FROM tasks WHERE thread=? AND project=? AND general=1").get(thread,project)
    : db.prepare("SELECT id FROM tasks WHERE thread=? AND project=? AND id=?").get(thread,project,taskId);
  if (!task) throw new Error("Task not found in this project.");
  return task.id;
}

// Call only after taskForSend or bindProject has verified the project.
export function continuationContext(db, taskId) {
  const task = db.prepare(`SELECT ${taskFields} FROM tasks WHERE id=?`).get(taskId);
  const latest = task.latestTurnId && db.prepare(`SELECT id,thread,taskId,status,local,
    substr(prompt,1,4000) AS prompt,
    CASE WHEN length(answer)>3000 THEN substr(answer,1,1500) || substr(answer,-1500) ELSE answer END AS answer
    FROM turns WHERE id=?`).get(task.latestTurnId);
  return routingContext(task, latest);
}

export function taskContext(db, turn) {
  const project = projectFor(db,turn.thread,turn.project);
  const task = db.prepare(`SELECT ${taskFields} FROM tasks WHERE id=? AND thread=? AND project=?`)
    .get(turn.taskId,turn.thread,project);
  if (!task) return;
  task.latestAnswer = task.latestTurnId
    ? db.prepare("SELECT substr(answer,1,1500) AS excerpt FROM turns WHERE id=?").get(task.latestTurnId).excerpt : "";
  if (turn.thread!==turn.agent) return {task,facts:[]};
  const facts=factsFor(db,turn.thread,project);
  if (turn.source!=="user" || db.prepare("SELECT 1 FROM delegations WHERE childTaskId=?").get(turn.taskId)) {
    const lead=turn.source==="user" && db.prepare(`SELECT k.thread FROM forge_assignments a
      JOIN tasks k ON k.id=a.parentTaskId WHERE a.childTaskId=? AND k.project=?`).get(turn.taskId,project);
    const approved=lead ? sharedFacts(db,turn.agent,project,lead.thread) : [];
    return {task,facts:recall(db,[...facts.filter(f=>!f.summary),...approved],turn.prompt).map(r=>r.fact)};
  }
  const shared=sharedFacts(db,turn.thread,project);
  return {task,facts:recall(db,[...facts,...shared],turn.prompt).map(r=>r.fact)};
}

// A generated helper name can contain a private brief. Only a deliberately
// renamed title may replace its public alias in cross-project history.
export const sessionTitle = `CASE WHEN k.renamed=0 AND EXISTS (SELECT 1 FROM delegations d WHERE d.childTaskId=k.id)
  THEN 'Delegated · ' || substr(k.id,1,8) ELSE k.title END`;

function uniqueTitle(db,thread,project,title,id) {
  if (db.prepare(`SELECT 1 FROM tasks WHERE thread=? AND project=? AND title=? COLLATE NOCASE AND id<>?`)
      .get(thread,project,title,id)) throw new Error("Choose a distinct task name.");
}

// Runs under the same write lock as enqueue. Pinning and archiving do not
// change the checkpoint revision, controller, worktree or provider thread.
function organizeTask(db,body,field,thread,project) {
  const id=field(body.id,"task",64,true);
  const task=db.prepare(`SELECT k.general,k.archived,${sessionTitle} AS title
    FROM tasks k WHERE k.id=? AND k.thread=? AND k.project=?`).get(id,thread,project);
  if (!task || body.project!==project) throw Error("Task not found in this project.");
  const {change}=body;
  if (change==="pin" || change==="unpin") {
    if (task.archived) throw Error("Restore this task before pinning it.");
    db.prepare("UPDATE tasks SET pinned=? WHERE id=?").run(Number(change==="pin"),id);
  } else if (change==="restore") {
    db.prepare("UPDATE tasks SET archived=0 WHERE id=?").run(id);
  } else if (change==="archive" || change==="rename") {
    if (task.general) throw Error("General cannot be renamed or archived.");
    if (db.prepare("SELECT 1 FROM turns WHERE taskId=? AND status IN ('queued','running') LIMIT 1").get(id)) {
      throw Error("Finish or stop pending turns first.");
    }
    if (change==="archive") {
      if (db.prepare(`SELECT 1 FROM delegations d JOIN turns t ON t.id=d.turnId
          WHERE d.parentTaskId=? AND t.status IN ('queued','running') LIMIT 1`).get(id)) {
        throw Error("Finish or stop pending delegations first.");
      }
      db.prepare("UPDATE tasks SET archived=1,pinned=0 WHERE id=?").run(id);
    } else {
      const title=field(body.title,"title",80,true);
      if (body.expectedTitle!==task.title) throw Error("Task name changed. Review the current name.");
      uniqueTitle(db,thread,project,title,id);
      db.prepare("UPDATE tasks SET title=?,renamed=1,revision=revision+1 WHERE id=?").run(title,id);
    }
  } else throw Error("Unknown task change.");
  return id;
}

export function changeTask(db, body, field, newId) {
  const thread = field(body.thread,"thread",64,true);
  const project = projectFor(db,thread,body.project);
  if (body.action === "organizeTask") return organizeTask(db,body,field,thread,project);
  if (body.action === "reasoning") {
    const id = field(body.id,"task",64,true);
    if (!["auto","default","low","medium","high"].includes(body.reasoning)) throw new Error("Invalid reasoning setting.");
    if (!Number.isInteger(body.revision) || !db.prepare(`UPDATE tasks SET reasoning=?,revision=revision+1
        WHERE id=? AND thread=? AND project=? AND revision=?`).run(body.reasoning,id,thread,project,body.revision).changes) {
      throw new Error("Task changed or unavailable. Check the current reasoning setting.");
    }
    return id;
  }
  if (body.action === "newTask" || body.action === "checkpoint") {
    const title = field(body.title,"title",80,true);
    const objective = field(body.objective ?? "","objective",2000);
    const creating = body.action === "newTask";
    const id = creating ? (newId ?? randomUUID()) : field(body.id,"task",64,true);
    uniqueTitle(db,thread,project,title,id);
    if (creating) {
      if (body.generalId !== undefined && body.generalId !== taskForSend(db,thread,undefined,body.project)) {
        throw new Error("The project changed. Reopen the conversation before creating a task.");
      }
      db.prepare("INSERT INTO tasks(id,thread,project,title,objective) VALUES(?,?,?,?,?)")
        .run(id,thread,project,title,objective);
      return id;
    }
    const fields = ["progress","evidence","decisions","nextActions"].map(key=>field(body[key],key,2000));
    if (!Number.isInteger(body.revision) || !db.prepare(`UPDATE tasks SET renamed=renamed OR title<>?,title=?,objective=?,progress=?,evidence=?,
        decisions=?,nextActions=?,checkpointEdited=1,revision=revision+1 WHERE id=? AND thread=? AND project=? AND revision=?
        AND (general=0 OR title=?)`).run(title,title,objective,...fields,id,thread,project,body.revision,title).changes) {
      throw new Error("Task changed or unavailable. Reopen the checkpoint and try again.");
    }
    return id;
  }

  const facts = factsFor(db,thread,project);
  if (body.action==="dismissMemory" || body.action==="acceptMemory") {
    const source=field(body.sourceTurnId,"source",64,true);
    const candidate=db.prepare("SELECT c.text FROM memory_candidates c JOIN turns t ON t.id=c.source JOIN tasks k ON t.taskId=k.id WHERE c.source=? AND t.thread=? AND t.agent=t.thread AND k.project=?").get(source,thread,project);
    if (!candidate?.text) throw Error("Suggestion unavailable. Reopen Memory.");
    suppressMemory(db,thread,project,candidate.text);
    if (body.action==="dismissMemory") return source;
  }
  if (body.action === "remember" || body.action==="acceptMemory") {
    const source = field(body.sourceTurnId,"source",64,true);
    const text = field(body.text,"fact",500,true);
    if (!db.prepare(`SELECT 1 FROM turns t JOIN tasks k ON k.id=t.taskId WHERE t.id=? AND t.thread=?
      AND t.agent=t.thread AND t.status='completed' AND t.local=0 AND k.project=?`).get(source,thread,project)) {
      throw new Error("Select a completed direct reply in this project.");
    }
    if (body.action==="remember" && body.summary===true) {
      checkSummary(text);
      if (!db.prepare(`SELECT 1 FROM turns WHERE id=? AND source='user'
          AND NOT EXISTS(SELECT 1 FROM delegations WHERE childTaskId=turns.taskId)`).get(source))
        throw Error("Select a direct user conversation.");
      if (facts.length>=128) throw Error("Delete a project fact before saving another.");
      const id=randomUUID();
      db.prepare("INSERT INTO facts(id,sourceTurnId,text) VALUES(?,?,?)").run(id,source,text);
      db.prepare("INSERT INTO completion_summaries VALUES(?)").run(id);
      return id;
    }
    checkMemory(text);
    suppressMemory(db,thread,project,text);
    db.prepare("UPDATE memory_candidates SET text=NULL WHERE source=?").run(source);
    if (facts.length >= 128) throw new Error("Keep up to 128 facts per agent and project. Delete one first.");
    const id = randomUUID();
    db.prepare("INSERT INTO facts(id,sourceTurnId,text) VALUES(?,?,?)").run(id,source,text);
    return id;
  }
  const id = field(body.id,"fact",64,true);
  if (!facts.some(f=>f.id===id && f.revision===body.revision)) {
    throw new Error("Fact changed or unavailable. Reopen Memory and try again.");
  }
  if (body.action==="shareMemory") {
    setAudience(db,facts.find(f=>f.id===id),body.audience,project,Date.now());
    return id;
  }
  if (!["forget","editFact"].includes(body.action)) throw new Error("Unknown action.");
  reviseMemory(db,thread,project,facts.find(f=>f.id===id),
    body.action==="forget" ? undefined : field(body.text,"fact",500,true));
  return id;
}
