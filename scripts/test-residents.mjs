import test, {after} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, rmSync, statSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {setTimeout as sleep} from "node:timers/promises";

const temp = mkdtempSync(path.join(tmpdir(),"residents-test-"));
after(()=>rmSync(temp,{force:true,recursive:true}));

// Isolate each fixture, including when npm test runs on a configured cloud server.
async function fixture(cloud=false) {
  delete process.env.DECK_OUTBOUND_WORKER;
  if (cloud) process.env.DECK_WORKSPACE = temp;
  else delete process.env.DECK_WORKSPACE;
  process.env.DECK_RESIDENTS_DIR = path.join(temp,randomUUID());
  const api = await import("./residents.mjs?" + randomUUID());
  const base = {name:"Test",provider:"codex",model:"",folder:"",instructions:"",memory:"",routine:"",intervalMinutes:0,dailyLimit:10};
  const create = fields => api.mutate({action:"create",profile:{...base,...fields}});
  const send = (thread,prompt="hi",requestId=randomUUID()) => api.mutate({action:"send",thread,prompt,requestId});
  const run = async (provider, task, config={}) => {
    const abort = new AbortController();
    const worker = api.runWorker(provider,{signal:abort.signal,tickMs:5,availableMemory:()=>8*1024**3,...config});
    try { await task(); }
    finally { abort.abort(); await worker; }
  };
  return {...api,create,send,base,run};
}

async function waitFor(condition) {
  const start = Date.now();
  while(!condition()) {
    if(Date.now()-start>4000) assert.fail("Worker timed out waiting for " + condition);
    await sleep(10);
  }
}

test("validation, idempotent submission, private folders and queued provider guard",async()=>{
  const {dataDir,mutate,create,send,snapshot,needsWorker,base} = await fixture();
  assert.equal(needsWorker(),false);
  assert.throws(()=>create({provider:"compatible"}),/model/);
  assert.throws(()=>create({provider:"unknown"}),/provider/);
  assert.throws(()=>create({folder:"relative"}),/folder/);
  assert.throws(()=>create({dailyLimit:0}),/runs/);
  assert.throws(()=>create({intervalMinutes:1}),/interval/);
  assert.throws(()=>mutate({action:"edit",id:"../bad",profile:base}),/not found/);
  const id = create(), other = create();
  const [a,b] = snapshot().agents;
  assert.notEqual(a.folder,b.folder);
  assert.equal(statSync(a.folder).isDirectory(),true);
  assert.equal(path.basename(dataDir),"local");
  assert.throws(()=>mutate({action:"group",members:[id,id],name:"Bad"}),/distinct/);
  const key = randomUUID();
  send(id,"hello",key);
  send(id,"hello",key);
  assert.throws(()=>send(id,"wrong",key),/already used/);
  assert.throws(()=>mutate({action:"edit",id,profile:{...base,provider:"claude"}}),/queued/);
  assert.equal(snapshot(id).turns.length,1);
  assert.equal(snapshot(other).turns.length,0);
  assert.equal(needsWorker(),true);
  // Concurrent tab polls and server instances share the startup reservation.
  assert.equal(needsWorker({reserve:true}),true);
  assert.equal(needsWorker({reserve:true}),false);
  mutate({action:"stop",id:snapshot(id).turns[0].id});
  assert.equal(needsWorker(),false);
});

test("cloud profiles cannot override the provisioned workspace",async()=>{
  const {create,snapshot,dataDir} = await fixture(true);
  create({folder:"/tmp"});
  assert.match(path.basename(dataDir),/^cloud-/);
  assert.equal(statSync(snapshot().agents[0].folder).ino,statSync(temp).ino);
});

test("opening a step 1 database keeps history, queued models, host policy and existing limits",async()=>{
  const {create,send,mutate,snapshot,run,dataDir} = await fixture();
  const settings = {provider:"claude",model:"default-model",cliOnly:false};
  mutate({action:"settings",settings});
  const id = create({provider:"compatible",model:"pinned",dailyLimit:3});
  send(id,"before");
  await run(async()=>"original reply",async()=>{
    await waitFor(()=>snapshot(id).turns[0].status==="completed");
  });
  send(id,"waiting");
  // Reproduce the pre-capacity, pre-task schema with real turn rows.
  const old = new DatabaseSync(path.join(dataDir,"state.sqlite"));
  old.exec(`DROP TABLE host; DROP TABLE providerLimits;
    DROP TABLE facts; DROP INDEX taskHistory; ALTER TABLE turns DROP COLUMN taskId; DROP TABLE tasks;`);
  old.close();
  const state = snapshot(id);
  assert.deepEqual(state.settings,{...settings,maxConcurrent:10});
  assert.equal(state.agents[0].dailyLimit,3);
  assert.equal(state.agents[0].runsToday,1);
  assert.equal(state.turns[0].answer,"original reply");
  assert.equal(state.tasks[0].title,"General");
  assert.equal(state.tasks[0].latestTurnId,state.turns[0].id);
  assert.ok(state.turns.every(t=>t.taskId===state.tasks[0].id));
  assert.equal(state.turns[1].status,"queued");
  mutate({action:"settings",settings:{...settings,maxConcurrent:4}});
  await run(async ({turn,history})=>[turn.provider,turn.model,history[0].answer].join(" "),async()=>{
    await waitFor(()=>snapshot(id).turns[1].status==="completed");
  });
  assert.equal(snapshot(id).turns[1].answer,"compatible pinned original reply");
});

test("step 2 rooms migrate once, retaining completed sources and pending turns under separate tasks",async()=>{
  const {create,send,mutate,snapshot,run,dataDir} = await fixture();
  const a=create({memory:"private",routine:"private routine"}), b=create();
  const room=mutate({action:"group",name:"Review",members:[a,b]});
  send(a,"private");
  await run(async()=>"original",async()=>{
    await waitFor(()=>snapshot(a).turns[0].status==="completed");
  });
  send(room,"group");
  const legacy=new DatabaseSync(path.join(dataDir,"state.sqlite"));
  legacy.exec("DROP TABLE facts; DROP INDEX taskHistory; ALTER TABLE turns DROP COLUMN taskId; DROP TABLE tasks;");
  legacy.close();
  const direct=snapshot(a), group=snapshot(room);
  const taskId=group.tasks[0].id;
  assert.notEqual(taskId,direct.tasks[0].id);
  assert.equal(direct.tasks[0].latestTurnId,direct.turns[0].id);
  assert.ok(group.turns.every(t=>t.taskId===taskId));
  const calls=[];
  await run(async input=>{calls.push(input);return "shared";},async()=>{
    await waitFor(()=>snapshot(room).turns.every(t=>t.status==="completed"));
  });
  assert.equal(snapshot(room).tasks[0].id,taskId);
  assert.deepEqual(calls.map(c=>c.history.length),[0,1]);
  assert.ok(calls.every(c=>!c.agent.memory && !c.agent.routine && !c.facts.length));
});

test("a cancelled first message never seeds future context and a cleared checkpoint stays empty",async()=>{
  const {create,send,mutate,snapshot,run}=await fixture();
  const thread=create();
  const current=()=>snapshot(thread).tasks[0];
  send(thread,"cancelled text");
  mutate({action:"stop",id:snapshot(thread).turns[0].id});
  assert.equal(current().objective,"");
  const complete=async prompt=>{
    send(thread,prompt);
    await run(async()=>"answer",async()=>{
      await waitFor(()=>snapshot(thread).turns.at(-1).status==="completed");
    });
  };
  await complete("accepted");
  assert.equal(current().objective,"accepted");
  mutate({action:"checkpoint",...current(),objective:""});
  await complete("new request");
  assert.equal(current().objective,"");
  const task={action:"newTask",thread,title:"Review",objective:""};
  assert.throws(()=>mutate({...task,generalId:"stale-project"}),/project changed/);
  mutate(task);
  assert.throws(()=>mutate({...task,title:"review"}),/distinct/);
  assert.throws(()=>mutate({...task,title:"General"}),/distinct/);
  assert.throws(()=>mutate({action:"checkpoint",...current(),evidence:"X".repeat(2001)}),/evidence/);
  const remember={action:"remember",thread,sourceTurnId:current().latestTurnId};
  assert.throws(()=>mutate({...remember,text:"x".repeat(501)}),/fact/);
  for (let i=0;i<128;i++) mutate({...remember,text:"fact "+i});
  assert.throws(()=>mutate({...remember,text:"overflow"}),/128/);
});

test("one worker, grouped in-order responses with no private history, pause and provider change",async()=>{
  const {create,send,mutate,snapshot,run,runWorker,base} = await fixture();
  const a = create({name:"Ann"}), b = create({name:"Bee"});
  const room = mutate({action:"group",members:[a,b],name:"Both"});
  mutate({action:"pause",id:a});
  send(a,"private");
  const calls = [];
  await run(async input=>{
    calls.push(input);
    return input.agent.name;
  }, async()=>{
    assert.equal(await runWorker(()=>assert.fail("unexpected second worker")),false);
    assert.equal(snapshot().online,true);
    assert.equal(calls.length,0);
    mutate({action:"resume",id:a});
    await waitFor(()=>snapshot(a).turns[0].status==="completed");
    mutate({action:"edit",id:a,profile:{...base,name:"Ann",provider:"claude"}});
    send(room);
    await waitFor(()=>snapshot(room).turns.every(t=>t.status==="completed"));
  });
  assert.equal(snapshot().online,false);
  assert.deepEqual(calls.map(c=>c.turn.provider),["codex","claude","codex"]);
  assert.deepEqual(calls.map(c=>c.history.map(h=>h.answer)),[[],[],["Ann"]]);
  assert.equal(calls[2].agentNames[a],"Ann");
});

test("stop a provider, retry failed turns, account for every attempt through UTC rollover",async()=>{
  const {create,send,mutate,snapshot,run} = await fixture();
  const id = create({dailyLimit:2});
  const turns = ()=>snapshot(id).turns;
  let now = Date.now(), attempts=0;
  send(id);
  await run(async ({signal,onActivity})=>{
    attempts++;
    if (attempts===1) {
      onActivity("Reading");
      await sleep(4000,undefined,{signal});
    }
    if(attempts===2) throw Error("Provider unavailable");
    return "done";
  },async()=>{
    await waitFor(()=>turns()[0].activity.includes("Reading"));
    mutate({action:"stop",id:turns()[0].id});
    await waitFor(()=>turns()[0].status==="stopped");
    mutate({action:"retry",id:turns()[0].id});
    await waitFor(()=>turns()[1].status==="failed");
    assert.equal(turns()[1].error,"Provider unavailable");
    mutate({action:"retry",id:turns()[1].id});
    await sleep(30);
    assert.equal(turns()[2].status,"queued");
    assert.equal(snapshot().agents[0].runsToday,2);
    now += 86_400_000;
    await waitFor(()=>turns()[2].status==="completed");
  },{now:()=>now});
});

test("missed routine ticks coalesce, interrupted provider calls require manual retry",async()=>{
  const {create,send,mutate,snapshot,run,needsWorker,dataDir,base} = await fixture();
  const id = create({routine:"report",intervalMinutes:15});
  assert.equal(needsWorker(),true);
  send(id);
  const db = new DatabaseSync(path.join(dataDir,"state.sqlite"));
  db.exec("UPDATE turns SET status='running'; INSERT INTO worker VALUES(1,'crashed',100)");
  db.close();
  const due = snapshot().agents[0].nextRun;
  const now = due + 60*60*1000;
  const prompts = [];
  await run(async ({turn})=>{prompts.push(turn.prompt);return "finished";},async()=>{
    await waitFor(()=>snapshot(id).turns[1]?.status==="completed");
    assert.equal(snapshot(id).turns[0].status,"failed");
    assert.equal(snapshot().agents[0].nextRun,now+15*60_000);
  },{now:()=>now});
  assert.deepEqual(prompts,["report"]);
  mutate({action:"edit",id,profile:base});
  assert.equal(needsWorker(),false);
});

test("shared read-only folders overlap, one active turn per agent and thread, idle lease released", async()=>{
  const {create,send,snapshot,mutate,run} = await fixture();
  const folder = mkdtempSync(path.join(temp,"shared-"));
  const a = create({folder}), b = create({folder}), c = create({folder});
  const room = mutate({action:"group",name:"Review",members:[a,b]});
  send(a);
  send(room);
  send(c);
  let now = Date.now();
  const started = [];
  const gate = Promise.withResolvers();
  await run(async ({agent,turn})=>{
    started.push([agent.id,turn.thread]);
    if (turn.thread===a) await gate.promise;
    return "OK";
  },async()=>{
    try {
      await waitFor(()=>snapshot(c).turns[0].status==="completed");
      assert.deepEqual(started,[[a,a],[c,c]]);
      assert.deepEqual(snapshot().capacity,{running:1,queued:2,memoryLimited:false});
    } finally { gate.resolve(); }
    await waitFor(()=>snapshot(room).turns.every(t=>t.status==="completed"));
    assert.deepEqual(started,[[a,a],[c,c],[a,room],[b,room]]);
    now += 61_000;
    await waitFor(()=>!snapshot().online);
  },{idleExit:true,now:()=>now});
});

test("host ceiling changes live, memory pressure delays starts without spending attempts or stopping work",async()=>{
  const {create,send,snapshot,mutate,run} = await fixture(true);
  const setLimit = maxConcurrent => mutate({action:"settings",settings:{...snapshot().settings,maxConcurrent}});
  for (const value of [0,11,1.5,"2",null]) assert.throws(()=>setLimit(value),/concurrent/);
  setLimit(2);
  mutate({action:"settings",settings:{provider:"codex",model:"",cliOnly:true}});
  assert.equal(snapshot().settings.maxConcurrent,2);
  const ids = Array.from({length:4},()=>create());
  ids.forEach(id=>send(id));
  let memory = 128;
  const gates = ids.map(()=>Promise.withResolvers());
  await run(async ({agent})=>{
    await gates[ids.indexOf(agent.id)].promise;
    return "OK";
  },async()=>{
    try {
      await waitFor(()=>snapshot().capacity.memoryLimited);
      assert.deepEqual(snapshot().capacity,{running:0,queued:4,memoryLimited:true});
      assert.ok(snapshot().agents.every(a=>a.runsToday===0));
      mutate({action:"pause",id:ids[2]});
      memory=4096;
      await waitFor(()=>snapshot().capacity.running===2);
      assert.deepEqual(snapshot().capacity,{running:2,queued:2,memoryLimited:false});
      setLimit(1);
      gates[0].resolve();
      await waitFor(()=>snapshot(ids[0]).turns[0].status==="completed");
      await sleep(25);
      assert.deepEqual(snapshot().capacity,{running:1,queued:2,memoryLimited:false});
      memory=16;
      setLimit(4);
      await waitFor(()=>snapshot().capacity.memoryLimited);
      assert.equal(snapshot(ids[1]).turns[0].status,"running");
      memory=4096;
      await waitFor(()=>snapshot(ids[3]).turns[0].status==="running");
      assert.equal(snapshot(ids[2]).turns[0].status,"queued");
      mutate({action:"resume",id:ids[2]});
      await waitFor(()=>snapshot().capacity.running===3);
    } finally { gates.forEach(g=>g.resolve()); }
    await waitFor(()=>snapshot().capacity.running===0);
    assert.ok(ids.every(id=>snapshot(id).turns[0].status==="completed"));
  },{availableMemory:()=>memory*1024**2});
});

test("opt-in caps preserve existing profiles and usage across edits, uncapped routines keep running",async()=>{
  const {create,send,snapshot,mutate,run,base} = await fixture();
  const legacy = create();
  const id = create({dailyLimit:undefined,intervalMinutes:15,routine:"check"});
  const agent = ()=>snapshot().agents[1];
  assert.equal(agent().dailyLimit,null);
  mutate({action:"edit",id:legacy,profile:{...base,dailyLimit:undefined}});
  assert.equal(snapshot().agents[0].dailyLimit,10);
  const now = agent().nextRun;
  for (let i=0;i<11;i++) send(id);
  const prompts = [];
  await run(async ({turn})=>{prompts.push(turn.prompt);return "done";},async()=>{
    await waitFor(()=>snapshot(id).turns[11]?.status==="completed");
    assert.equal(prompts.at(-1),"check");
    mutate({action:"edit",id,profile:{...agent(),dailyLimit:12}});
    send(id,"next");
    await sleep(30);
    assert.equal(snapshot(id).turns.at(-1).status,"queued");
    mutate({action:"edit",id,profile:{...agent(),dailyLimit:null}});
    await waitFor(()=>snapshot(id).turns.at(-1).status==="completed");
    assert.equal(prompts.length,13);
  },{now:()=>now});
});

test("provider exhaustion persists across restarts, other providers continue and only waiting work resumes",async()=>{
  const {create,send,snapshot,mutate,run} = await fixture();
  mutate({action:"settings",settings:{...snapshot().settings,maxConcurrent:1}});
  const a=create(), b=create(), c=create({provider:"claude"});
  for (const id of [a,b,c]) send(id);
  let now=Date.now();
  const attempts=[];
  const provider=async({agent})=>{
    attempts.push(agent.id);
    if (agent.id===a) throw Object.assign(Error("Quota exceeded"),{code:"PROVIDER_LIMIT",retryAfterMs:60_000});
    return "done";
  };
  await run(provider,async()=>{
    await waitFor(()=>snapshot(c).turns[0].status==="completed");
    assert.equal(snapshot(a).turns[0].status,"failed");
    assert.equal(snapshot(b).turns[0].status,"queued");
    assert.equal(snapshot().agents[1].runsToday,0);
  },{now:()=>now});
  assert.equal(snapshot().agents[1].providerLimitedUntil,now+60_000);
  await run(provider,async()=>{
    await sleep(25);
    assert.deepEqual(attempts,[a,c]);
    now+=60_000;
    await waitFor(()=>snapshot(b).turns[0].status==="completed");
    assert.deepEqual(attempts,[a,c,b]);
  },{now:()=>now});
});

test("workspace CLI policy covers profiles, groups, schedules, retries and worker claims", async () => {
  const { snapshot, mutate, create, send, run, dataDir, base } = await fixture();
  assert.deepEqual(snapshot().settings, { provider:"codex", model:"", cliOnly:true, maxConcurrent:10 });
  const configure = cliOnly => mutate({action:"settings",settings:{provider:"claude",model:"example",cliOnly}});
  const profile = {...base, provider:"compatible",model:"model"};
  assert.throws(()=>create(profile),/CLI only/);
  configure(false);
  const api = create({...profile,routine:"check",intervalMinutes:30});
  assert.throws(()=>configure(true),/routines/);
  mutate({action:"edit",id:api,profile});
  const cli = create();
  const room = mutate({action:"group",name:"Mixed",members:[cli,api]});
  send(api);
  assert.throws(()=>configure(true),/pending/);
  const id = snapshot(api).turns[0].id;
  mutate({action:"stop",id});
  configure(true);
  assert.deepEqual(snapshot().settings,{provider:"claude",model:"example",cliOnly:true,maxConcurrent:10});
  assert.throws(()=>send(api),/CLI only/);
  assert.throws(()=>send(room),/CLI only/);
  assert.equal(snapshot(room).turns.length,0);
  assert.throws(()=>mutate({action:"retry",id}),/CLI only/);
  const db = new DatabaseSync(path.join(dataDir,"state.sqlite"));
  db.prepare("UPDATE turns SET cancelled=0,status='queued' WHERE id=?").run(id);
  db.close();
  let calls = 0;
  await run(async()=>{calls++;return "unexpected";}, async()=>{
    await waitFor(()=>snapshot(api).turns[0].status==="failed");
  });
  assert.equal(calls,0);
  assert.equal(snapshot(api).agents[0].runsToday,0);
});

test("status reads the selected checkpoint once while paused and never enters context, attempts or facts",async()=>{
  const {create,send,mutate,snapshot,run,needsWorker}=await fixture();
  const thread=create({memory:"private note"}), peer=create();
  const room=mutate({action:"group",name:"Release",members:[thread,peer]});
  mutate({action:"pause",id:thread});
  const id=mutate({action:"newTask",thread,title:"Audit",objective:"Inspect changes"});
  mutate({action:"checkpoint",...snapshot(thread).tasks[1],progress:"Tests passed",nextActions:"Review diff"});
  const lookup={action:"send",thread,taskId:id,prompt:"Where did we leave off?",requestId:randomUUID()};
  mutate(lookup);
  mutate(lookup);
  send(room,"/status");
  assert.equal(needsWorker(),false);
  const state=snapshot(thread), group=snapshot(room);
  assert.equal(state.turns.length,1);
  assert.equal(group.turns.length,1);
  assert.doesNotMatch(group.turns[0].answer,/private note|Tests passed/);
  assert.match(state.turns[0].answer,/Tests passed[\s\S]*Review diff/);
  assert.equal(state.turns[0].local,1);
  assert.equal(state.agents[0].runsToday,0);
  assert.equal(state.tasks[1].latestTurnId,null);
  assert.throws(()=>mutate({action:"rate",id:state.turns[0].id,rating:1}));
  assert.throws(()=>mutate({action:"remember",thread,sourceTurnId:state.turns[0].id,text:"skip"}));
  mutate({action:"resume",id:thread});
  mutate({...lookup,prompt:"git status",requestId:randomUUID()});
  const calls=[];
  await run(async work=>{calls.push(work);return "clean";},async()=>{
    await waitFor(()=>snapshot(thread).turns.at(-1).status==="completed");
  });
  assert.deepEqual(calls.map(c=>c.history),[[]]);
  mutate({...lookup,requestId:randomUUID()});
  assert.match(snapshot(thread).turns.at(-1).answer,/clean/);
  assert.equal(snapshot(thread).tasks[1].latestTurnId,calls[0].turn.id);
});

test("Codex task rules, frozen retries, usage and operator feedback survive worker restarts",async()=>{
  const {create,send,mutate,snapshot,run,base}=await fixture();
  const thread=create({model:"reviewer"});
  const current=()=>snapshot(thread).tasks[0], turns=()=>snapshot(thread).turns;
  const set=reasoning=>mutate({action:"reasoning",...current(),reasoning});
  assert.throws(()=>set("expensive"));
  send(thread,"Summarize the test log");
  send(thread,"Review the README and identify one setup risk");
  send(thread,"Investigate the root cause of a race condition");
  const stale=current();
  set("low");
  assert.throws(()=>mutate({action:"reasoning",...stale,reasoning:"default"}));
  send(thread,"Review the diff");
  set("default");
  send(thread,"status");
  const calls=[];
  await run(async ({turn,onUsage})=>{
    calls.push(turn.effort);
    onUsage({inputTokens:120,outputTokens:8});
    if (turn.effort==="high") throw Error("CLI unavailable");
    return "result";
  },async()=>{await waitFor(()=>turns().at(-1).status==="completed");});
  assert.deepEqual(calls,["low","medium","high","low",""]);
  assert.equal(current().objective,turns()[0].prompt);
  assert.ok(turns().every(t=>t.model==="reviewer" && t.reason && t.durationMs>=0 && t.inputTokens===120 && t.outputTokens===8));
  const rate=rating=>mutate({action:"rate",id:turns()[1].id,rating});
  rate(1);
  assert.equal(turns()[1].rating,1);
  assert.throws(()=>rate(2));
  rate(null);
  assert.equal(turns()[1].rating,null);
  const retry={action:"retry",id:turns()[2].id};
  mutate(retry);
  assert.equal(turns().at(-1).effort,"high");
  mutate({action:"stop",id:turns().at(-1).id});
  mutate({action:"edit",id:thread,profile:{...base,provider:"claude"}});
  assert.throws(()=>mutate(retry),/changed/);
  send(thread,"Review this log");
  assert.equal(turns().at(-1).effort,"");
});

test("stale routes and incompatible requests cannot spill work into a paid adapter",async()=>{
  const {create,send,mutate,snapshot,base}=await fixture();
  const id=create();
  const expectedRoutes=snapshot().agents;
  mutate({action:"settings",settings:{...snapshot().settings,cliOnly:false}});
  mutate({action:"edit",id,profile:{...base,provider:"compatible",model:"chat"}});
  assert.throws(()=>mutate({action:"edit",id,profile:base,expectedRoute:expectedRoutes[0]}),/changed/);
  assert.throws(()=>mutate({action:"send",thread:id,prompt:"hi",requestId:randomUUID(),expectedRoutes,reasoning:"auto"}),/changed/);
  const cli=create();
  const room=mutate({action:"group",name:"Mixed",members:[cli,id]});
  assert.throws(()=>send(room,"Inspect the repository"),/no workspace/);
  assert.throws(()=>send(cli,"Please deploy to production"),/Read-only/);
  assert.equal(snapshot().capacity.queued,0);
  send(room,"Compare these two excerpts");
  assert.deepEqual(snapshot(room).turns.map(t=>[t.provider,t.effort]),[["codex","medium"],["compatible",""]]);
});

test("step 3 upgrades preserve queued work without reinterpretation and reject runtime drift",async()=>{
  const {create,send,snapshot,run,dataDir}=await fixture();
  const id=create();
  send(id,"Review the summary");
  send(id,"status");
  const old=new DatabaseSync(path.join(dataDir,"state.sqlite"));
  for (const column of ["effort","reason","local","inputTokens","outputTokens","durationMs","rating"]) {
    old.exec("ALTER TABLE turns DROP COLUMN "+column);
  }
  old.exec(`ALTER TABLE tasks DROP COLUMN reasoning; ALTER TABLE tasks DROP COLUMN checkpointEdited;
    UPDATE turns SET model='other',status='queued',answer='' WHERE prompt='status';`);
  old.close();
  const turns=()=>snapshot(id).turns;
  assert.equal(turns()[0].effort,"");
  assert.equal(turns()[1].local,0);
  const calls=[];
  await run(async({turn})=>{calls.push(turn.prompt);return "reply";},async()=>{
    await waitFor(()=>turns()[1].status==="failed");
  });
  assert.match(turns()[1].error,/runtime changed/);
  assert.deepEqual(calls,["Review the summary"]);
  assert.equal(snapshot(id).agents[0].runsToday,1);
});

test("macOS warning admits one per heartbeat, critical pauses starts, recovery keeps existing turns",async()=>{
  const {macMemory} = await import("./resident-execution.mjs");
  const {create,send,snapshot,run,mutate} = await fixture();
  mutate({action:"settings",settings:{...snapshot().settings,maxConcurrent:3}});
  const ids = Array.from({length:4},()=>create());
  ids.forEach(id=>send(id));
  const gate = Promise.withResolvers();
  let level="4", tick=0;
  const starts=[];
  await run(async()=>{
    starts.push(tick);
    await gate.promise;
    return "done";
  },async()=>{
    try {
      await waitFor(()=>snapshot().capacity.pressure==="critical");
      assert.equal(snapshot().capacity.memoryLimited,true);
      assert.ok(snapshot().agents.every(a=>!a.runsToday));
      level="2";
      await waitFor(()=>starts.length===3);
      assert.equal(new Set(starts).size,3);
      assert.deepEqual(snapshot().capacity,{running:3,queued:1,memoryLimited:false,pressure:"elevated"});
      level="4";
      await waitFor(()=>snapshot().capacity.pressure==="critical");
      assert.equal(snapshot().capacity.running,3);
      gate.resolve();
      await waitFor(()=>!snapshot().capacity.running);
      assert.equal(starts.length,3);
      level="1";
      await waitFor(()=>snapshot(ids[3]).turns[0].status==="completed");
      assert.equal(starts.length,4);
      assert.ok(snapshot().agents.every(a=>a.runsToday===1));
    } finally { gate.resolve(); }
  },{availableMemory:()=>{tick++;return macMemory(level);}});
});

test("follow-ups keep negative delivery instructions separate from requests to deliver",async()=>{
  const {routePrompt}=await import("./resident-routing.mjs");
  const follow=(...fields)=>routePrompt({provider:"codex",permissions:{files:"write"}},"do it","auto",{fields});
  assert.equal(follow("Implement the fix. Do not push, merge or deploy.","No commit was made.").effort,"high");
  assert.ok(follow("Do not commit. Push the branch.").blocked);
  assert.ok(follow("Don't deploy","Merge the PR").blocked);
});

test("one agent can finish another task while a follow-up waits for its own history", async()=>{
  const {create,send,mutate,snapshot,run}=await fixture();
  const thread=create();
  const other=mutate({action:"newTask",thread,title:"Second",objective:""});
  const gate=Promise.withResolvers();
  const histories=new Map();
  send(thread,"first");
  await run(async({turn,history,onActivity})=>{
    histories.set(turn.prompt,history.map(row=>row.prompt));
    if (turn.prompt==="first") {
      onActivity("Reading files");
      await gate.promise;
    }
    return "done";
  },async()=>{
    try {
      await waitFor(()=>histories.has("first"));
      send(thread,"follow up");
      mutate({action:"send",thread,taskId:other,prompt:"second",requestId:randomUUID()});
      await waitFor(()=>snapshot(thread).turns.some(t=>t.taskId===other && t.status==="completed"));
      assert.deepEqual(histories.get("second"),[]);
      assert.equal(histories.has("follow up"),false);
      assert.match(snapshot(thread).turns.find(t=>t.prompt==="first").activity,/Reading files/);
    } finally { gate.resolve(); }
    await waitFor(()=>histories.has("follow up"));
    assert.deepEqual(histories.get("follow up"),["first"]);
  });
});
