// Synthetic SQLite fixture only. No live histories, CLI workers or network.
import { DatabaseSync } from "node:sqlite";
import { strict as assert } from "node:assert";
import { installMemory, memoryCommand, recall } from "./resident-memory.mjs";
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

// Fixed contrast cases with a literal distractor and an unrelated query.
// Exercise the no-FTS path too, independently of SQLite compile options.
const fallback=new DatabaseSync(":memory:");
const examples=[
  ["concise responses","Keep replies brief"],
  ["production deployment","Deploy to prod on Fridays"],
  ["db latency","Track database delay"],
  ["repo documentation","Update repository docs"],
  ["bug notifications","Send alerts for defects"],
  ["postgresql dependencies","Pin postgres deps"],
  ["detailed summaries","Write comprehensive recaps"],
  ["authentication","Use authn checks"],
  ["release","Release checklist"],
  ["lunch",null],
  ["colour behaviour","Color behavior follows the theme"],
  ["failing tests","Investigate test failures"],
  ["billing",null],
  ["specifications",null],
];
const corpus=["Use detailed responses","Production alerts","Avoid db migrations",
  ...examples.map(([,expected])=>expected).filter(Boolean)].map((text,id)=>({text,id}));
for (const expand of [false,true]) {
  let correct=0;
  for (const [query,expected] of examples) {
    const [hit]=recall(fallback,corpus,query,1,expand);
    if ((hit.score ? hit.fact.text : null)===expected) correct++;
  }
  console.log(expand ? "Expanded" : "Literal","top result or abstention",correct,"of",examples.length);
  if (expand) assert.equal(correct,examples.length);
}
fallback.close();
