// Synthetic SQLite fixture only. No live histories, CLI workers or network.
import { DatabaseSync } from "node:sqlite";
import { strict as assert } from "node:assert";
import { installMemory, memoryCommand } from "./resident-memory.mjs";
import { factsFor } from "./resident-tasks.mjs";

const db=new DatabaseSync(":memory:");
db.exec(`
  CREATE TABLE agents(id TEXT PRIMARY KEY,profile TEXT);
  CREATE TABLE resident_projects(agent TEXT,folder TEXT);
  CREATE TABLE tasks(id TEXT PRIMARY KEY,thread TEXT,project TEXT,title TEXT);
  CREATE INDEX projectTasks ON tasks(thread,project);
  CREATE TABLE turns(id TEXT PRIMARY KEY,agent TEXT,thread TEXT,taskId TEXT,createdAt INTEGER,status TEXT);
  CREATE INDEX taskHistory ON turns(taskId,status);
  CREATE TABLE facts(id TEXT PRIMARY KEY,sourceTurnId TEXT,text TEXT,revision INTEGER DEFAULT 0);
  CREATE INDEX factSources ON facts(sourceTurnId);
  CREATE TABLE delegations(childTaskId TEXT);
  INSERT INTO agents VALUES('owner','{"folder":"p0"}');
  BEGIN;
`);
const task=db.prepare("INSERT INTO tasks VALUES(?,'owner',?,'General')");
const turn=db.prepare("INSERT INTO turns VALUES(?,'owner','owner',?,0,'running')");
const fact=db.prepare("INSERT INTO facts(id,sourceTurnId,text) VALUES(?,?,?)");
for (let i=0;i<100;i++) {
  task.run(String(i),"p"+i);
  turn.run(String(i),String(i));
  for (let j=0;j<100;j++) fact.run(i+"-"+j,String(i),"release item"+j+" project"+i);
}
db.exec("COMMIT");
installMemory(db);
for (const query of ["/tasks","/recall item96"]) {
  const samples=[];
  for (let i=0;i<205;i++) {
    const start=performance.now();
    const result=memoryCommand(db,"owner","p0","fixture",query,factsFor(db,"owner","p0"));
    const duration=performance.now()-start;
    assert.equal(result,query==="/tasks" ? "General · 1 running" : "Project · release item96 project0");
    if (i>=5) samples.push(duration);
  }
  samples.sort((a,b)=>a-b);
  console.log(query,"p50",samples[99].toFixed(2),"ms, p95",samples[189].toFixed(2),"ms");
}
db.close();
