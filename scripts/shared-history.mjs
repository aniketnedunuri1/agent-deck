// One-time, offline handoff between trusted installations. Export only the
// selected projects' portable records. Never copy a SQLite file to a new host.
import { DatabaseSync } from "node:sqlite";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { restricted } from "./resident-permissions.mjs";
import { ensureGeneral } from "./resident-tasks.mjs";
import { catalog, sharedRoot } from "./resident-cloud.mjs";

function check(ok, message) {
  if (!ok) throw Error(message);
}

export function exportHistory(file, projects) {
  const db=new DatabaseSync(file,{readOnly:true});
  try {
    db.exec("BEGIN");
    const agents=[];
    for (const row of db.prepare("SELECT id,profile FROM agents").all()) {
      const {name,folder,instructions,memory,model,provider,dailyLimit,chat}=JSON.parse(row.profile);
      const folders=[folder,...db.prepare("SELECT folder FROM resident_projects WHERE agent=?").all(row.id).map(r=>r.folder)];
      const selected=folders.filter(p=>Object.hasOwn(projects,p));
      if (!selected.length) continue;
      check(selected[0]===folder,"Include the primary project for each selected agent.");
      const tasks=[];
      for (const dir of selected) {
        for (const task of db.prepare(`SELECT id,general,title,objective,progress,evidence,decisions,nextActions,
          revision,reasoning,pinned,archived,renamed,checkpointEdited FROM tasks WHERE thread=? AND project=?`).all(row.id,dir)) {
          const turns=db.prepare(`SELECT id,prompt,answer,createdAt,status,model,provider,local,effort,durationMs,
            inputTokens,outputTokens,rating FROM turns WHERE taskId=? ORDER BY coalesce(dispatchOrder,rowid)`).all(task.id);
          check(!turns.some(t=>["running","queued"].includes(t.status)),"Finish or stop pending Mac work before exporting.");
          const facts=db.prepare(`SELECT f.id,f.sourceTurnId,f.text,f.revision FROM facts f
            JOIN turns t ON t.id=f.sourceTurnId WHERE t.taskId=?`).all(task.id);
          tasks.push({...task,project:projects[dir],turns,facts});
        }
      }
      agents.push({id:row.id,name,instructions,memory,model,provider,dailyLimit,chat,primary:projects[folder],tasks});
    }
    check(agents.length,"No agents use the selected projects.");
    return {version:1,agents};
  } finally { db.close(); }
}

export function importHistory(db, bundle, projects, pairs={}) {
  check(bundle.version===1,"Unknown export format.");
  const resolve=name=>{
    const found=projects.filter(p=>p.name===name);
    check(found.length===1,"Connect each exported project under a unique name first.");
    return found[0].folder;
  };
  db.exec("PRAGMA foreign_keys=ON; BEGIN IMMEDIATE");
  try {
    check(!db.prepare("SELECT 1 FROM turns WHERE status IN ('queued','running')").get(),"Wait for the cloud queue to drain.");
    db.exec("CREATE TABLE IF NOT EXISTS shared_imports(source TEXT PRIMARY KEY, target TEXT NOT NULL REFERENCES agents(id))");
    let imported=0;
    for (const source of bundle.agents) {
      const target=Object.hasOwn(pairs,source.id) ? pairs[source.id] : source.id;
      const previous=db.prepare("SELECT target FROM shared_imports WHERE source=?").get(source.id);
      if (previous) {
        check(previous.target===target,"Agent already imported under another identity.");
        continue;
      }
      const folder=resolve(source.primary);
      const existing=db.prepare("SELECT profile FROM agents WHERE id=?").get(target);
      if (existing) {
        const profile=JSON.parse(existing.profile);
        check(pairs[source.id]===target && profile.folder===folder && profile.provider===source.provider,
          "Explicitly pair only agents with the same primary project and provider.");
        if (source.memory && !profile.memory.includes(source.memory)) {
          profile.memory=[profile.memory,source.memory].filter(Boolean).join("\n\n");
          check(profile.memory.length<=16000,"Review the combined notes before importing.");
          db.prepare("UPDATE agents SET profile=? WHERE id=?").run(JSON.stringify(profile),target);
        }
      } else {
        check(target===source.id,"Paired cloud agent missing.");
        const {name,instructions,memory,provider,model,dailyLimit,chat}=source;
        check(!db.prepare("SELECT 1 FROM agents WHERE lower(json_extract(profile,'$.name'))=lower(?)").get(name),
          "Agent name already exists. Pair the identities explicitly.");
        db.prepare("INSERT INTO agents(id,profile) VALUES(?,?)").run(target,JSON.stringify({
          name,instructions,memory,provider,model,dailyLimit,chat,folder,runner:"exec",permissions:restricted,
          routine:"",intervalMinutes:0,
        }));
      }
      db.prepare("INSERT INTO shared_imports VALUES(?,?)").run(source.id,target);
      for (const task of source.tasks) {
        const project=resolve(task.project);
        if (project!==folder) db.prepare("INSERT OR IGNORE INTO resident_projects VALUES(?,?)").run(target,project);
        const general=task.general && !db.prepare("SELECT 1 FROM tasks WHERE thread=? AND project=? AND general=1").get(target,project);
        const title=task.general && !general ? "Mac · "+task.title : task.title;
        db.prepare(`INSERT INTO tasks(id,thread,project,general,title,objective,progress,evidence,decisions,nextActions,
          revision,reasoning,pinned,archived,renamed,checkpointEdited) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
          .run(task.id,target,project,Number(general),title,task.objective,task.progress,task.evidence,task.decisions,
            task.nextActions,task.revision,task.reasoning,task.pinned,task.archived,task.renamed,task.checkpointEdited);
        for (const turn of task.turns) {
          check(["completed","stopped","failed"].includes(turn.status),"Only settled messages can be imported.");
          db.prepare(`INSERT INTO turns(id,thread,agent,taskId,request,prompt,answer,createdAt,status,model,provider,
            local,effort,durationMs,inputTokens,outputTokens,rating,source,reason) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'user','Imported history')`)
            .run(turn.id,target,target,task.id,"import:"+turn.id,turn.prompt,turn.answer,turn.createdAt,turn.status,
              turn.model,turn.provider,turn.local,turn.effort,turn.durationMs,turn.inputTokens,turn.outputTokens,turn.rating);
        }
        for (const fact of task.facts) {
          check(task.turns.some(turn=>turn.id===fact.sourceTurnId),"Fact source missing.");
          db.prepare("INSERT INTO facts VALUES(?,?,?,?)").run(fact.id,fact.sourceTurnId,fact.text,fact.revision);
        }
        imported++;
      }
      ensureGeneral(db,target);
    }
    db.exec("COMMIT");
    return imported;
  } catch(error) { db.exec("ROLLBACK"); throw error; }
}

if (import.meta.main) {
  const [action,file,map,output]=process.argv.slice(2);
  const json=path=>JSON.parse(readFileSync(path,"utf8"));
  if (action==="export") {
    writeFileSync(output,JSON.stringify(exportHistory(file,json(map))),{flag:"wx",mode:0o600});
  } else if (action==="import" && sharedRoot()) {
    const {dataDir}=await import("./residents.mjs");
    const path=join(dataDir,"state.sqlite");
    check(statSync(path).size,"Initialize the shared installation first.");
    const db=new DatabaseSync(path);
    try { console.log("Imported tasks",importHistory(db,json(file),catalog(process.env.DECK_WORKSPACE,sharedRoot()),json(map))); }
    finally { db.close(); }
  } else throw Error("Use export DB PROJECT_MAP OUTPUT or import BUNDLE AGENT_PAIRS on the shared host.");
}
