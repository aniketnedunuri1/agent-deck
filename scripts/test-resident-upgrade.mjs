// Run with the reviewed pre-routing source tree as argv[2]. Never opens
// either installation's application data or starts a provider.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
const home=realpathSync(mkdtempSync(join(tmpdir(),"deck-upgrade-")));
try {
  const dir=name=>{const folder=join(home,name);mkdirSync(folder);return folder;};
  const project=dir("fixture"),projectsRoot=dir("projects");
  process.env={HOME:home,DECK_RESIDENTS_DIR:dir("state"),DECK_PROJECTS_DIR:projectsRoot,DECK_WORKSPACE:project,
    DECK_OUTBOUND_WORKER:"1",DECK_MANAGED_WORKER:"1"};
  const before=await import(pathToFileURL(resolve(process.argv[2],"scripts/residents.mjs")).href);
  const thread=before.mutate({action:"chat",project,provider:"claude",prompt:"Initial"});
  const taskId=before.snapshot(thread).tasks[0].id;
  const owner=randomUUID(),now=Date.now();
  const poll={owner,workspace:project,projectsRoot,availableMemory:2**32,jobs:[]};
  const initial=before.exchangeWorker({...poll,sequence:1},now).work[0];
  const result={answer:"Historical reply",error:"",durationMs:1,inputTokens:null,outputTokens:null};
  before.exchangeWorker({...poll,sequence:2,jobs:[{id:initial.turn.id,result}]},now+1100);
  const oldClient={action:"send",thread,taskId,project,prompt:"Queued",requestId:randomUUID()};
  before.mutate(oldClient);
  const previous=before.snapshot(thread);
  const after=await import("./residents.mjs");
  assert.equal(previous.tasks[0].execution,undefined);
  assert.equal(after.snapshot(thread).tasks[0].execution,"cloud");
  assert.deepEqual(after.snapshot(thread).turns,previous.turns);
  after.mutate(oldClient);
  const queued=after.exchangeWorker({...poll,sequence:3},now+2200).work;
  assert.equal(queued.length,1);
  assert.equal(queued[0].turn.provider,"claude");
  assert.equal(queued[0].turn.taskId,taskId);
  assert.equal(queued[0].history[0].answer,result.answer);
  process.env.DECK_DRAIN="1";
  after.exchangeWorker({...poll,sequence:4,jobs:[{id:queued[0].turn.id,result}]},now+3300);
  assert.equal(after.snapshot(thread).turns.length,2);
  process.env.DECK_HOST_ROUTING="1";
  const id=after.dashboard().projects[0].projectId;
  after.enrollMac([id]);
  const local=after.mutate({action:"chat",provider:"codex",project,execution:"local"});
  delete process.env.DECK_DRAIN;
  after.mutate({...oldClient,requestId:randomUUID()});
  const job=after.exchangeWorker({...poll,protocol:2,sequence:5},now+4400).work[0];
  assert.equal(job.turn.provider,"claude");
  after.exchangeWorker({...poll,protocol:2,sequence:6,jobs:[{id:job.turn.id,attempt:job.turn.attempt,result}]},now+5500);
  delete process.env.DECK_HOST_ROUTING;
  assert.equal(before.snapshot(thread).turns.length,3);
  assert.equal(after.snapshot(local).tasks[0].execution,"local");
  process.env.DECK_HOST_ROUTING="1";
  assert.equal(after.dashboard().projects[0].projectId,id);
  assert.equal(after.snapshot(thread).tasks[0].id,taskId);
  console.log("Legacy database, Claude history, pending work, old client, v1/v2 drain and rollback passed.");
} finally { rmSync(home,{recursive:true,force:true}); }
