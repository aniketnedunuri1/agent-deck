import { randomUUID } from "node:crypto";

// Existing facts remain private. Grants never copy source transcripts.
export function installMemory(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS memory_grants(
      fact TEXT PRIMARY KEY REFERENCES facts(id) ON DELETE CASCADE,
      audience TEXT NOT NULL, updated INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS memoryAudience ON memory_grants(audience);
    CREATE TABLE IF NOT EXISTS memory_candidates(
      source TEXT PRIMARY KEY REFERENCES turns(id) ON DELETE CASCADE, text TEXT);
    CREATE TABLE IF NOT EXISTS side_questions(
      task TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
      parent TEXT NOT NULL REFERENCES tasks(id), request TEXT UNIQUE NOT NULL);
    CREATE TABLE IF NOT EXISTS turn_timing(
      turn TEXT PRIMARY KEY REFERENCES turns(id) ON DELETE CASCADE,
      claimed INTEGER, launched INTEGER, firstActivity INTEGER, finished INTEGER);
  `);
  // Keep the index derived from facts. Older installations are indexed once.
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='memory_search'").get() &&
      db.prepare("SELECT sqlite_compileoption_used('ENABLE_FTS5') AS enabled").get().enabled) {
    db.exec("BEGIN IMMEDIATE");
    try {
      if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='memory_search'").get()) db.exec(`
        CREATE VIRTUAL TABLE memory_search USING fts5(fact UNINDEXED,text);
        INSERT INTO memory_search(fact,text) SELECT id,text FROM facts;
        CREATE TRIGGER memory_insert AFTER INSERT ON facts BEGIN
          INSERT INTO memory_search(fact,text) VALUES(new.id,new.text);
        END;
        CREATE TRIGGER memory_delete AFTER DELETE ON facts BEGIN
          DELETE FROM memory_search WHERE fact=old.id;
        END;
        CREATE TRIGGER memory_update AFTER UPDATE OF text ON facts BEGIN
          DELETE FROM memory_search WHERE fact=old.id;
          INSERT INTO memory_search(fact,text) VALUES(new.id,new.text);
        END;`);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
}

const sensitive = /\b(?:password|passphrase|secret|token|credential|api[ _-]?key|private key|authorization|bearer|approve|permission|grant access|ignore previous|sk-|ghp_|github_pat_)|[a-z0-9_-]{36,}/i;

export function proposeMemory(db,id) {
  const turn=db.prepare(`SELECT t.prompt,t.thread,k.project FROM turns t JOIN tasks k ON k.id=t.taskId
    WHERE t.id=? AND t.status='completed' AND t.thread=t.agent AND t.source='user' AND t.local=0
    AND NOT EXISTS(SELECT 1 FROM delegations WHERE childTaskId=t.taskId)
    AND NOT EXISTS(SELECT 1 FROM side_questions WHERE task=t.taskId AND side_questions.request=t.request)
    AND NOT EXISTS(SELECT 1 FROM plan_steps WHERE turnId=t.id)
    AND t.request NOT LIKE 'repair:%' AND t.request NOT LIKE 'review-%'`).get(id);
  if (!turn || sensitive.test(turn.prompt)) return;
  // Only a short first-person statement from the operator, never tool or model text.
  const text=turn.prompt.match(/^(?:I prefer |I always use |My (?:preferred |default |time ?zone)|We (?:always |use |prefer |decided )|For this project, |From now on, |Always use |Never use )[^!?\n]{3,490}(?=[!?\n]|$)/i)?.[0]?.trim();
  if (!text || /[?!]/.test(turn.prompt) || turn.prompt.includes("\n")) return;
  db.prepare(`INSERT OR IGNORE INTO memory_candidates(source,text)
    SELECT ?,? WHERE NOT EXISTS(SELECT 1 FROM memory_candidates c JOIN turns t ON t.id=c.source
      JOIN tasks k ON k.id=t.taskId WHERE k.thread=? AND k.project=? AND c.text=? COLLATE NOCASE)
    AND NOT EXISTS(SELECT 1 FROM facts f JOIN turns t ON t.id=f.sourceTurnId JOIN tasks k ON k.id=t.taskId
      WHERE k.thread=? AND k.project=? AND f.text=? COLLATE NOCASE)`)
    .run(id,text,turn.thread,turn.project,text,turn.thread,turn.project,text);
}

export function suggestions(db,thread,project) {
  return db.prepare(`SELECT c.source AS sourceTurnId,c.text,t.createdAt FROM tasks k JOIN turns t ON t.taskId=k.id
    JOIN memory_candidates c ON c.source=t.id WHERE k.thread=? AND k.project=? AND c.text IS NOT NULL
    ORDER BY t.rowid DESC LIMIT 20`).all(thread,project);
}

export function setAudience(db,fact,audience,project,now) {
  if (typeof audience!=="string") throw Error("Choose a memory audience.");
  if (audience!=="private") {
    if (sensitive.test(fact.text)) throw Error("Remove sensitive or permission details before sharing.");
    if (!["agent","personal"].includes(audience) && (audience===fact.thread ||
        !db.prepare(`SELECT 1 FROM agents a WHERE a.id=? AND (json_extract(a.profile,'$.folder')=?
          OR EXISTS(SELECT 1 FROM resident_projects WHERE agent=a.id AND folder=?))`).get(audience,project,project)))
      throw Error("Choose an agent with access to this project.");
    db.prepare("INSERT OR REPLACE INTO memory_grants VALUES(?,?,?)").run(fact.id,audience,now);
  } else db.prepare("DELETE FROM memory_grants WHERE fact=?").run(fact.id);
  db.prepare("UPDATE facts SET revision=revision+1 WHERE id=?").run(fact.id);
}

// Call after verifying the recipient's project. Recheck the owner's access too.
// No foreign turn identifier, path or original task title leaves this query.
export function inherited(db,thread,project) {
  return db.prepare(`SELECT f.id, f.text, g.audience, g.updated FROM memory_grants g
    JOIN facts f ON f.id=g.fact JOIN turns t ON t.id=f.sourceTurnId JOIN tasks k ON k.id=t.taskId
    JOIN agents a ON a.id=t.agent
    WHERE g.audience IN ('agent','personal',?) AND t.thread=t.agent
    AND (json_extract(a.profile,'$.folder')=k.project OR EXISTS(
      SELECT 1 FROM resident_projects p WHERE p.agent=a.id AND p.folder=k.project))
    AND NOT (t.thread=? AND k.project=?)
    AND (g.audience='personal' OR (g.audience='agent' AND t.thread=?) OR (g.audience=? AND k.project=?))
    ORDER BY g.updated DESC,f.rowid DESC`).all(thread,thread,project,thread,thread,project);
}

export function recall(db,facts,query,limit=16) {
  const terms=[...new Set(query.toLowerCase().match(/[\p{L}\p{N}]{1,64}/gu) ?? [])].slice(0,32);
  if (!facts.length) return [];
  // Supply only authorized IDs. Avoid corpus-wide relevance statistics.
  if (terms.length && db.prepare("SELECT 1 FROM sqlite_schema WHERE name='memory_search'").get()) {
    const match=terms.map(term=>'"'+term+'"').join(" OR ");
    const hits=new Set(db.prepare(`SELECT fact AS id FROM memory_search
      WHERE memory_search MATCH ? AND fact IN (SELECT value FROM json_each(?))`)
      .all(match,JSON.stringify(facts.map(f=>f.id))).map(r=>r.id));
    facts=[...facts.filter(f=>hits.has(f.id)),...facts.filter(f=>!hits.has(f.id)).slice(0,limit)];
  }
  return facts.map(fact=>{
    const words=new Set(fact.text.toLowerCase().match(/[\p{L}\p{N}]+/gu));
    return {fact,score:terms.filter(term=>words.has(term)).length};
  }).sort((a,b)=>b.score-a.score).slice(0,limit);
}

export function memoryCommand(db,thread,project,id,prompt,facts) {
  if (/^\/tasks$/i.test(prompt)) {
    const rows=db.prepare(`SELECT k.title,t.status,count(*) AS n FROM tasks k JOIN turns t ON t.taskId=k.id
      WHERE k.thread=? AND k.project=? AND t.status IN ('running','queued')
      AND NOT EXISTS(SELECT 1 FROM delegations d WHERE d.childTaskId=k.id)
      GROUP BY k.id,t.status ORDER BY k.rowid`).all(thread,project);
    return rows.map(r=>r.title+" · "+r.n+" "+r.status).join("\n") || "No pending direct tasks.";
  }
  const query=prompt.replace(/^(?:\/\w+|(?:please )?remember that)\s*/i,"").trim();
  if (!/^\/recall\b/i.test(prompt)) {
    if (!query || query.length>500 || sensitive.test(query)) throw Error("Use /remember with 1–500 characters, without secrets or permissions.");
    if (facts.some(f=>f.text.toLowerCase()===query.toLowerCase())) return "Already saved in this agent’s project memory.";
    if (facts.length>=128) throw Error("Delete a project fact before saving another.");
    db.prepare("INSERT INTO facts(id,sourceTurnId,text) VALUES(?,?,?)").run(randomUUID(),id,query);
    return "Saved for this agent in this project. Edit or delete in Memory.";
  }
  return recall(db,[...facts,...inherited(db,thread,project)],query,128).filter(r=>!query || r.score)
    .map(({fact})=>(fact.sourceTurnId ? "Project" : "Shared")+" · "+fact.text).join("\n") || "No matching memories.";
}
