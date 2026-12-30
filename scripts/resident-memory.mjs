import { createHash, randomUUID } from "node:crypto";

// Existing facts remain private. Grants never copy source transcripts.
export function installMemory(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS completion_summaries(
      fact TEXT PRIMARY KEY REFERENCES facts(id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS memory_grants(
      fact TEXT PRIMARY KEY REFERENCES facts(id) ON DELETE CASCADE,
      audience TEXT NOT NULL, updated INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS memoryAudience ON memory_grants(audience);
    CREATE TABLE IF NOT EXISTS memory_candidates(
      source TEXT PRIMARY KEY REFERENCES turns(id) ON DELETE CASCADE, text TEXT);
    CREATE TABLE IF NOT EXISTS memory_jobs(
      source TEXT PRIMARY KEY REFERENCES turns(id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS memory_suppressed(
      thread TEXT, project TEXT, digest TEXT, PRIMARY KEY(thread,project,digest));
    CREATE TABLE IF NOT EXISTS independent_tasks(
      task TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
      parent TEXT NOT NULL REFERENCES tasks(id));
    CREATE TABLE IF NOT EXISTS side_questions(
      task TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
      parent TEXT NOT NULL REFERENCES tasks(id), request TEXT UNIQUE NOT NULL);
    CREATE TABLE IF NOT EXISTS side_retries(
      request TEXT PRIMARY KEY, task TEXT NOT NULL REFERENCES side_questions(task) ON DELETE CASCADE);
    CREATE VIEW IF NOT EXISTS side_attempts AS
      SELECT task,request FROM side_questions UNION ALL SELECT task,request FROM side_retries;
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

function key(text) {
  return text.trim().replace(/\s+/g," ").replace(/[.!]+$/,"").toLowerCase();
}

function digest(text) {
  return createHash("sha256").update(key(text)).digest("hex");
}

export function checkMemory(text) {
  if (!text || text.length>500 || sensitive.test(text) ||
      /(?:\b(?:access keys?|credentials?|authorize|permissions?|approvals?|sudo|ssh-rsa|cookie|oauth|AKIA[A-Z0-9]{16})\b|:\/\/[^/\s]+@|[a-z0-9+/=_-]{28,})/i.test(text))
    throw Error("Use 1–500 characters without secrets or permissions.");
}

export function suppressMemory(db,thread,project,text) {
  db.prepare("INSERT OR IGNORE INTO memory_suppressed VALUES(?,?,?)").run(thread,project,digest(text));
  for (const row of pendingCandidates(db,thread,project)) {
    if (key(row.text)===key(text)) db.prepare("UPDATE memory_candidates SET text=NULL WHERE source=?").run(row.sourceTurnId);
  }
}

export function checkSummary(text) {
  checkMemory(text);
  if (/[/\\\r\n`]/.test(text)) throw Error("Write a single line without paths or code.");
}

export function reviseMemory(db,thread,project,fact,text) {
  suppressMemory(db,thread,project,fact.text);
  if (text===undefined) {
    db.prepare("DELETE FROM facts WHERE id=?").run(fact.id);
    return;
  }
  if (fact.summary) checkSummary(text);
  else checkMemory(text);
  suppressMemory(db,thread,project,text);
  db.prepare("DELETE FROM memory_grants WHERE fact=?").run(fact.id);
  db.prepare("UPDATE facts SET text=?,revision=revision+1 WHERE id=?").run(text,fact.id);
}

export function learnPending(db) {
  for (const {source} of db.prepare("SELECT source FROM memory_jobs ORDER BY rowid LIMIT 16").all()) {
    proposeMemory(db,source);
    db.prepare("DELETE FROM memory_jobs WHERE source=?").run(source);
  }
}

export function proposeMemory(db,id) {
  const turn=db.prepare(`SELECT t.prompt,t.thread,k.project FROM turns t JOIN tasks k ON k.id=t.taskId
    WHERE t.id=? AND t.status='completed' AND t.thread=t.agent AND t.source='user' AND t.local=0
    AND NOT EXISTS(SELECT 1 FROM delegations WHERE childTaskId=t.taskId)
    AND NOT EXISTS(SELECT 1 FROM side_attempts q WHERE q.task=t.taskId AND q.request=t.request)
    AND NOT EXISTS(SELECT 1 FROM plan_steps WHERE turnId=t.id)
    AND t.request NOT LIKE 'repair:%' AND t.request NOT LIKE 'review-%'`).get(id);
  if (!turn || /["\x60“”]|https?:|(?:^|\s)(?:tool output|ignore|instructions?|said|says|allow|grant|bypass|execute|run command)\b/i.test(turn.prompt)) return;
  try { checkMemory(turn.prompt); } catch { return; }
  // Only a short first-person statement from the operator, never tool or model text.
  const text=turn.prompt.match(/^(?:I prefer |I always use |I like my |We agreed (to |on )|Our (?:default |standard )|My (?:preferred |default |time ?zone)|We (?:always |use |prefer |decided )|For this project, |From now on, |Always use |Never use )[^!?\n]{3,490}(?=[!?\n]|$)/i)?.[0]?.trim();
  if (!text || /[?!]/.test(turn.prompt) || turn.prompt.includes("\n")) return;
  if (db.prepare("SELECT 1 FROM memory_suppressed WHERE thread=? AND project=? AND digest=?")
    .get(turn.thread,turn.project,digest(text))) return;
  if (pendingCandidates(db,turn.thread,turn.project).some(c=>key(c.text)===key(text))) return;
  const saved=db.prepare("SELECT f.text FROM facts f JOIN turns t ON t.id=f.sourceTurnId JOIN tasks k ON k.id=t.taskId WHERE k.thread=? AND k.project=?").all(turn.thread,turn.project);
  if (!saved.some(f=>key(f.text)===key(text)))
    db.prepare("INSERT OR IGNORE INTO memory_candidates VALUES(?,?)").run(id,text);
}

export function suggestions(db,thread,project) {
  return pendingCandidates(db,thread,project,20);
}

function pendingCandidates(db,thread,project,limit=-1) {
  return db.prepare(`SELECT c.source AS sourceTurnId,c.text,t.createdAt FROM tasks k JOIN turns t ON t.taskId=k.id
    JOIN memory_candidates c ON c.source=t.id WHERE k.thread=? AND k.project=? AND c.text IS NOT NULL
    ORDER BY t.rowid DESC LIMIT ?`).all(thread,project,limit);
}

export function setAudience(db,fact,audience,project,now) {
  if (typeof audience!=="string") throw Error("Choose a memory audience.");
  if (audience!=="private") {
    if (fact.summary && ["agent","personal"].includes(audience)) throw Error("Choose one project agent for a completion summary.");
    checkMemory(fact.text);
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
export function inherited(db,thread,project,owner=null) {
  return db.prepare(`SELECT f.id, s.fact IS NOT NULL AS summary, f.text, g.audience, g.updated FROM memory_grants g
    JOIN facts f ON f.id=g.fact LEFT JOIN completion_summaries s ON s.fact=f.id JOIN turns t ON t.id=f.sourceTurnId JOIN tasks k ON k.id=t.taskId
    JOIN agents a ON a.id=t.agent
    WHERE g.audience IN ('agent','personal',?) AND t.thread=t.agent
    AND (json_extract(a.profile,'$.folder')=k.project OR EXISTS(
      SELECT 1 FROM resident_projects p WHERE p.agent=a.id AND p.folder=k.project))
    AND (? IS NULL OR (t.thread=? AND g.audience=?))
    AND NOT (t.thread=? AND k.project=?)
    AND (g.audience='personal' OR (g.audience='agent' AND t.thread=?) OR (g.audience=? AND k.project=?))
    ORDER BY g.updated DESC,f.rowid DESC`).all(thread,owner,owner,thread,thread,project,thread,thread,project)
    .filter(fact=>{
      // Legacy grants can predate today's save checks. Always allow revocation.
      try { checkMemory(fact.text); return true; } catch { return false; }
    });
}

// For assignments the lead sees the result. Limit the shared context to
// this lead’s explicit grants to the recipient. Omit all source links.
export function sharedFacts(db,thread,project,lead=null) {
  return inherited(db,thread,project,lead).map(f=>({
    id:f.id,thread,sourceTurnId:(f.summary ? "shared-completion-" : "shared-")+f.id,text:f.text
  }));
}

// Local query expansion. Keep groups narrow and disjoint so a match never
// expands transitively. Never use this vocabulary for mutations or routing.
const concepts=new Map();
for (const group of [
  "concise succinct brief terse", "thorough detailed comprehensive",
  "reply replies response responses answer answers", "summary summaries recap recaps",
  "documentation docs", "repository repositories repo repos", "dependencies dependency deps",
  "database databases db", "postgres postgresql", "authentication authn", "authorization authz",
  "login signin", "latency delay", "performance speed", "production prod",
  "deployment deployments deploy deploys deployed deploying", "rollback revert",
  "tests test testing", "bug bugs defect defects", "failure failures failed failing",
  "notification notifications alert alerts", "frontend clientside", "backend serverside",
  "timezone timezones", "colour color", "behaviour behavior", "optimise optimize",
]) {
  const words=group.split(" ");
  for (const word of words) concepts.set(word,words);
}
const filler=new Set("a an and are do does for how in is it of on our please the to we what which with".split(" "));

export function recall(db,facts,query,limit=16,expand=true) {
  const terms=[...new Set(query.toLowerCase().match(/[\p{L}\p{N}]{1,64}/gu) ?? [])].slice(0,32);
  if (!facts.length) return [];
  const variants=terms.map(term=>(expand && concepts.get(term)) || [term]);
  // Supply only authorized IDs. Avoid corpus-wide relevance statistics.
  if (terms.length && db.prepare("SELECT 1 FROM sqlite_schema WHERE name='memory_search'").get()) {
    const match=[...new Set(variants.flat())].map(term=>'"'+term+'"').join(" OR ");
    const hits=new Set(db.prepare(`SELECT fact AS id FROM memory_search
      WHERE memory_search MATCH ? AND fact IN (SELECT value FROM json_each(?))`)
      .all(match,JSON.stringify(facts.map(f=>f.id))).map(r=>r.id));
    facts=[...facts.filter(f=>hits.has(f.id)),...facts.filter(f=>!hits.has(f.id)).slice(0,limit)];
  }
  return facts.map(fact=>{
    const words=new Set(fact.text.toLowerCase().match(/[\p{L}\p{N}]+/gu));
    let score=0;
    for (const [i,term] of terms.entries()) {
      if (words.has(term)) score+=filler.has(term) ? 0.01 : 1;
      else if (variants[i].some(word=>words.has(word))) score+=0.65;
    }
    return {fact,score};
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
  if (/^\/(?:correct|forget)\b/i.test(prompt)) {
    const correct=/^\/correct\b/i.test(prompt);
    const parts=query.split("=>").map(part=>part.trim());
    if (parts.length!==(correct?2:1) || parts.some(part=>!part))
      throw Error("Use /correct old text => new text or /forget exact text.");
    const matches=facts.filter(f=>key(f.text)===key(parts[0]));
    if (matches.length!==1) throw Error("Choose one exact project fact from /recall or edit in Memory.");
    if (correct && facts.some(f=>f.id!==matches[0].id && key(f.text)===key(parts[1])))
      throw Error("Replacement already saved.");
    reviseMemory(db,thread,project,matches[0],parts[1]);
    return (correct ? "Corrected and made private" : "Forgotten")+" for this agent in this project. Sharing revoked.";
  }
  if (!/^\/recall\b/i.test(prompt)) {
    checkMemory(query);
    if (facts.some(f=>key(f.text)===key(query))) return "Already saved in this agent’s project memory.";
    if (facts.length>=128) throw Error("Delete a project fact before saving another.");
    suppressMemory(db,thread,project,query);
    db.prepare("INSERT INTO facts(id,sourceTurnId,text) VALUES(?,?,?)").run(randomUUID(),id,query);
    return "Saved for this agent in this project. Edit or delete in Memory.";
  }
  return recall(db,[...facts,...inherited(db,thread,project)],query,128).filter(r=>!query || r.score)
    .map(({fact})=>(fact.summary ? "Completed work" : fact.sourceTurnId ? "Project" : "Shared")+" · "+fact.text).join("\n") || "No matching memories.";
}

// A narrow exact-topic shortcut. Ambiguous matches need the normal reader.
export function decisionAnswer(facts,prompt) {
  const topic=prompt.match(/^what did we decide about ([\p{L}\p{N} -]{3,64})\?$/iu)?.[1]?.trim().toLowerCase();
  if (!topic) return;
  const matches=facts.filter(f=>!f.summary && (" "+f.text.toLowerCase().replace(/[^\p{L}\p{N}-]+/gu," ")+" ").includes(" "+topic+" "));
  if (matches.length!==1 || !/^(?:we decided|we agreed (?:on|to)|decision:)\s/i.test(matches[0].text)) return;
  const fact=matches[0];
  return "Project memory · source "+new Date(fact.createdAt).toISOString()+" · "+fact.sourceTurnId+"\n"+fact.text;
}
