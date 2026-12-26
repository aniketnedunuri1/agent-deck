import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const workerOptions = {tickMs:3, availableMemory:()=>8*1024**3};

async function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(),"resident-tasks-"));
  const before = process.env;
  process.env = {...before, DECK_RESIDENTS_DIR:root};
  delete process.env.DECK_WORKSPACE;
  t.after(()=>{
    process.env = before;
    rmSync(root,{recursive:true,force:true});
  });
  const {snapshot,mutate,runWorker} = await import("./residents.mjs?" + randomUUID());
  const profile = {name:"Reviewer",provider:"codex",model:"first",folder:mkdtempSync(path.join(root,"project-")),
    instructions:"",memory:"",routine:"",intervalMinutes:0,dailyLimit:null};
  const thread = mutate({action:"create",profile});
  const edit = changes => mutate({action:"edit",id:thread,profile:{...profile,...changes}});
  const send = (prompt,taskId,target=thread,requestId=randomUUID()) =>
    mutate({action:"send",thread:target,prompt,taskId,requestId});
  const newTask = (title,target=thread) => mutate({action:"newTask",thread:target,title,objective:"Inspect " + title});

  // Restart between batches to prove context survives outside the worker's memory.
  async function drain(now=Date.now) {
    const calls = [];
    const stop = new AbortController();
    const worker = runWorker(async input=>{
      calls.push(input);
      return "Result for " + input.turn.prompt;
    },{...workerOptions,signal:stop.signal,now});
    try {
      const deadline = Date.now() + 5000;
      while (true) {
        const {running,queued} = snapshot().capacity;
        if (!running && !queued) return calls;
        if (Date.now()>deadline) assert.fail("Timed out draining the queue");
        await sleep(10);
      }
    } finally {
      stop.abort();
      await worker;
    }
  }
  return {thread,profile,edit,send,newTask,drain,mutate,snapshot,runWorker,root};
}

test("checkpoints and sourced facts survive the 30-turn window and a model change",async t=>{
  const {thread,edit,send,newTask,drain,mutate,snapshot} = await fixture(t);
  const id = newTask("Dependencies");
  send("original finding",id);
  await drain();
  const {tasks,turns} = snapshot(thread);
  assert.equal(tasks[0].title,"General");
  assert.equal(tasks[1].latestTurnId,turns[0].id);
  const fields = {title:"Dependency review",objective:"Audit the release",progress:"Checked the lockfile",
    evidence:"package-lock.json",decisions:"Approve upgrade?",nextActions:"Check breaking changes"};
  const checkpoint = {action:"checkpoint",thread,id,revision:tasks[1].revision,...fields};
  mutate(checkpoint);
  assert.throws(()=>mutate({...checkpoint,progress:"stale edit"}));
  mutate({action:"remember",thread,sourceTurnId:turns[0].id,text:"Target Node 24"});

  for (let i=1;i<=31;i++) send("check " + i,id);
  send("unrelated");
  const general = (await drain()).at(-1);
  assert.equal(general.task.id,tasks[0].id);
  assert.deepEqual(general.history,[]);
  edit({model:"second"});
  send("continue",id);
  const [next] = await drain();
  assert.equal(next.turn.model,"second");
  assert.equal(next.task.id,id);
  assert.equal(next.task.latestAnswer,"Result for check 31");
  for (const [key,value] of Object.entries(fields)) assert.equal(next.task[key],value);
  assert.deepEqual(next.history.map(h=>h.prompt),Array.from({length:30},(_,i)=>"check " + (i+2)));
  assert.equal(next.facts[0].sourceTurnId,turns[0].id);
  assert.equal(next.facts[0].text,"Target Node 24");
  assert.equal(snapshot(thread).turns.length,34);
});

test("an interrupted attempt preserves the last completed task state until explicit retry",async t=>{
  const {thread,send,newTask,drain,mutate,snapshot,runWorker} = await fixture(t);
  const id = newTask("Release");
  send("inspect",id);
  await drain();
  send("follow up",id);
  const stop = new AbortController();
  await runWorker(async ({signal})=>{
    stop.abort();
    await sleep(5000,undefined,{signal});
  },{...workerOptions,signal:AbortSignal.any([stop.signal,AbortSignal.timeout(5000)])});
  const {turns,tasks} = snapshot(thread);
  assert.equal(turns[1].status,"failed");
  assert.equal(tasks[1].latestTurnId,turns[0].id);
  assert.deepEqual(await drain(),[]);
  mutate({action:"retry",id:turns[1].id});
  const [retry] = await drain();
  assert.equal(retry.turn.taskId,id);
  assert.equal(retry.task.latestAnswer,turns[0].answer);
  assert.deepEqual(retry.history.map(h=>h.id),[turns[0].id]);
  assert.equal(snapshot(thread).tasks[1].latestTurnId,retry.turn.id);
});

test("facts keep their source through edits, stay private to one agent and never enter rooms",async t=>{
  const {thread,profile,send,newTask,drain,mutate,snapshot} = await fixture(t);
  const other = mutate({action:"create",profile:{...profile,name:"Peer"}});
  const room = mutate({action:"group",name:"Review",members:[thread,other]});
  const task = newTask("Private");
  send("private report",task);
  const sourceTurnId = snapshot(thread).turns[0].id;
  const remember = {action:"remember",thread,sourceTurnId,text:"Initial fact"};
  assert.throws(()=>mutate(remember));
  await drain();
  const id = mutate(remember);
  const original = snapshot(thread).facts[0];
  assert.equal(original.id,id);
  assert.throws(()=>mutate({...remember,thread:other}));
  assert.throws(()=>mutate({action:"forget",thread:other,id,revision:original.revision}));
  mutate({action:"editFact",thread,id,revision:original.revision,text:"Corrected fact"});
  assert.throws(()=>mutate({action:"forget",thread,id,revision:original.revision}));
  const corrected = snapshot(thread).facts[0];
  assert.equal(corrected.sourceTurnId,sourceTurnId);
  assert.equal(corrected.text,"Corrected fact");
  send("follow up",task);
  assert.equal((await drain())[0].facts[0].text,corrected.text);
  assert.deepEqual(snapshot(other).facts,[]);
  assert.deepEqual(snapshot(room).facts,[]);
  assert.throws(()=>send("wrong task",task,room));
  const shared = newTask("Public",room);
  send("room discussion",shared,room);
  const replies = await drain();
  assert.deepEqual(replies.map(r=>r.agent.id),[thread,other]);
  for (const reply of replies) {
    assert.deepEqual(reply.facts,[]);
    assert.equal(reply.task.id,shared);
    assert.ok(reply.history.every(h=>h.thread===room));
  }
  assert.throws(()=>mutate({...remember,thread:room,sourceTurnId:replies[0].turn.id}));
  mutate({action:"forget",thread,id,revision:corrected.revision});
  assert.deepEqual(snapshot(thread).facts,[]);
  send("check again",task);
  assert.deepEqual((await drain())[0].facts,[]);
});

test("switching folders isolates direct and room tasks, history and fact sources until return",async t=>{
  const {thread,root,profile,edit,send,newTask,drain,mutate,snapshot} = await fixture(t);
  const other = mutate({action:"create",profile:{...profile,name:"Colleague"}});
  const room = mutate({action:"group",name:"Project room",members:[thread,other]});
  const shared = newTask("Room task",room);
  const folder = mkdtempSync(path.join(root,"another-"));
  send("project A discussion",shared,room);
  // A peer's queued reply still needs this member's project scope.
  mutate({action:"stop",id:snapshot(room).turns[0].id});
  assert.throws(()=>edit({folder}),/group turns/);
  send("remaining topic",shared,room);
  const task = newTask("Audit");
  const requestId = randomUUID();
  send("start",task,thread,requestId);
  assert.throws(()=>send("start",undefined,thread,requestId));
  await drain();
  const sourceTurnId = snapshot(thread).turns[0].id;
  const remember = {action:"remember",thread,sourceTurnId,text:"Only for project A"};
  mutate(remember);
  const original = snapshot(thread);
  const originalRoom = snapshot(room);
  edit({folder});
  const project = snapshot(thread);
  assert.deepEqual(project.tasks.map(a=>a.title),["General"]);
  assert.notEqual(project.tasks[0].id,original.tasks[0].id);
  assert.deepEqual(project.turns,[]);
  assert.deepEqual(project.facts,[]);
  assert.deepEqual(snapshot(room).turns,[]);
  assert.deepEqual(snapshot(room).tasks.map(a=>a.title),["General"]);
  assert.throws(()=>send("foreign room task",shared,room));
  assert.throws(()=>mutate({action:"retry",id:originalRoom.turns[0].id}));
  assert.throws(()=>send("foreign",task));
  assert.throws(()=>mutate(remember));
  send("project B");
  const [call] = await drain();
  assert.deepEqual(call.facts,[]);
  assert.deepEqual(call.history,[]);
  edit({});
  const restored = snapshot(thread);
  assert.deepEqual(restored.tasks,original.tasks);
  assert.deepEqual(restored.facts,original.facts);
  assert.deepEqual(restored.turns,original.turns);
  assert.deepEqual(snapshot(room).turns,originalRoom.turns);
});

test("routines use General even when the last direct message selected a different task",async t=>{
  const {thread,edit,send,newTask,drain,snapshot} = await fixture(t);
  edit({routine:"daily summary",intervalMinutes:15});
  send("special topic",newTask("Special"));
  const {agents,tasks} = snapshot(thread);
  const [,scheduled] = await drain(()=>agents[0].nextRun);
  assert.equal(scheduled.turn.source,"routine");
  assert.equal(scheduled.turn.taskId,tasks[0].id);
  assert.deepEqual(scheduled.history,[]);
});
