import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { registerHooks } from "node:module";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

async function fixture(t,runner="exec") {
  const root=realpathSync(mkdtempSync(join(tmpdir(),"deck-sessions-")));
  const before=process.env;
  process.env={HOME:root,CODEX_HOME:root,DECK_RESIDENTS_DIR:join(root,"state")};
  t.after(()=>{process.env=before;rmSync(root,{recursive:true,force:true});});
  writeFileSync(join(root,"auth.json"),JSON.stringify({auth_mode:"chatgpt",tokens:{access_token:"fake",account_id:"fixture"}}));
  const project=join(root,"one"),other=join(root,"two");
  mkdirSync(project);
  mkdirSync(other);
  const api=await import("./residents.mjs?"+randomUUID());
  const {mutate,snapshot}=api;
  const thread=mutate({action:"create",profile:{name:"Forge",provider:"codex",model:"",folder:project,
    instructions:"private instructions",memory:"",routine:"",intervalMinutes:0,runner}});
  const taskId=snapshot(thread).tasks[0].id;
  const target={thread,project,taskId};
  const first={controller:randomUUID(),controlRevision:1};
  const second={controller:randomUUID(),controlRevision:1};
  const state=(tab=first)=>snapshot(thread,project,tab.controller);
  const control=(action,tab,extra={})=>mutate({action,...target,...tab,...extra});
  const send=(prompt,tab={},extra={})=>mutate({action:"send",requestId:randomUUID(),runner,prompt,...target,...tab,...extra});
  const run=async(provider,check)=>{
    const stop=new AbortController();
    const worker=api.runWorker(provider,{signal:stop.signal,tickMs:5,availableMemory:()=>2**32});
    try { await check(); }
    finally { stop.abort(); await worker; }
  };
  return {...api,thread,project,taskId,other,first,second,state,control,send,run};
}

async function until(check) {
  const end=Date.now()+4000;
  while (!check()) {
    if (Date.now()>end) assert.fail("Timed out waiting for "+check);
    await sleep(10);
  }
}

test("two tabs, reconnect and return fence stale sends, retries and duplicate handoffs",async t=>{
  const {control,send,first,second,state,mutate,ControlConflict,listSessions}=await fixture(t);
  send("private prompt");
  const id=state().turns[0].id;
  mutate({action:"stop",id});
  control("intervene",first,{controlRevision:0});
  assert.throws(()=>control("intervene",second,{controlRevision:0}),ControlConflict);
  assert.equal(state().tasks[0].control.mine,true);
  assert.equal(state(second).tasks[0].control.mine,false);
  assert.equal(listSessions()[0].control,"operator");
  for (const data of [state(second),listSessions()]) assert.ok(!JSON.stringify(data).includes(first.controller));
  assert.ok(!JSON.stringify(listSessions()).match(/private (prompt|instructions)/));
  assert.throws(()=>send("late"),ControlConflict);
  assert.throws(()=>send("/status",second),ControlConflict);
  assert.throws(()=>mutate({action:"retry",id,...second}),ControlConflict);
  assert.throws(()=>control("renewControl",second),ControlConflict);
  assert.throws(()=>control("returnControl",second),ControlConflict);
  control("renewControl",first);
  send("/status",first);
  control("returnControl",first);
  assert.ok(state().tasks[0].control.returnedAt);
  assert.throws(()=>control("returnControl",first),ControlConflict);
  assert.throws(()=>send("old",first),ControlConflict);
  send("after",{}, {controlRevision:2});
  assert.equal(state().turns.length,3);
});

for (const runner of ["exec","native"]) test(runner+" drains one turn, preserves held work and resumes in actual conversation order",async t=>{
  const {control,send,first,state,run,needsWorker,mutate,thread,other,snapshot,listSessions}=await fixture(t,runner);
  mutate({action:"addProject",thread,folder:other});
  const sibling={project:other,taskId:snapshot(thread,other).tasks[0].id};
  const calls=[];
  const gate=Promise.withResolvers();
  const provider=async ({turn,history,task})=>{
    calls.push({prompt:turn.prompt,history:history.map(h=>h.prompt),last:task.latestAnswer});
    if (turn.prompt==="active") await gate.promise;
    return "reply "+turn.prompt;
  };
  send("active");
  send("held");
  await run(provider,async()=>{
    try {
      await until(()=>calls.length===1);
      control("intervene",first,{controlRevision:0});
      assert.equal(state().tasks[0].control.state,"draining");
      assert.throws(()=>send("too soon",first),/Wait for control/);
      assert.throws(()=>control("returnControl",first),/Finish or stop/);
      send("sibling",{},sibling);
      if (runner==="native") await until(()=>calls.length===2);
    } finally { gate.resolve(); }
    await until(()=>state().tasks[0].control.state==="operator" && snapshot(thread,other).turns[0].status==="completed");
    assert.equal(listSessions().find(s=>s.project===other).status,"completed");
    send("manual",first);
    assert.throws(()=>control("returnControl",first),/Finish or stop/);
    await until(()=>state().turns.at(-1).status==="completed");
  });
  assert.equal(needsWorker(),false);
  assert.deepEqual(calls.map(c=>c.prompt),["active","sibling","manual"]);
  assert.deepEqual(calls.at(-1).history,["active"]);
  control("returnControl",first);
  assert.equal(needsWorker(),true);
  await run(provider,async()=>{
    await until(()=>state().turns[1].status==="completed");
    assert.equal(state().tasks[0].latestTurnId,state().turns[1].id);
    send("follow-up",{controlRevision:2});
    await until(()=>state().turns.at(-1).status==="completed");
  });
  assert.deepEqual(calls.at(-1),{prompt:"follow-up",history:["active","manual","held"],last:"reply held"});
  assert.equal(calls.length,5);
});

test("expired controller cannot dispatch or renew, reclaim stops its queued work without replay",async t=>{
  const {control,send,first,second,state,needsWorker,dataDir}=await fixture(t);
  send("held");
  control("intervene",first,{controlRevision:0});
  send("unstarted",first);
  assert.equal(needsWorker(),true);
  const db=new DatabaseSync(join(dataDir,"state.sqlite"));
  db.exec("UPDATE session_controls SET expires=0");
  db.close();
  assert.equal(needsWorker(),false);
  assert.equal(state().tasks[0].control.state,"expired");
  assert.throws(()=>control("renewControl",first),/no longer/);
  assert.throws(()=>send("late",first),/Wait for control/);
  control("intervene",second);
  assert.equal(state(second).tasks[0].control.mine,true);
  assert.throws(()=>send("late",first),/changed/);
  assert.deepEqual(state().turns.map(t=>t.status),["queued","stopped"]);
  control("returnControl",{...second,controlRevision:2});
  assert.equal(needsWorker(),true);
});

test("session discovery and controller authority follow approved project grants",async t=>{
  const {thread,project,other,first,control,mutate,snapshot,listSessions}=await fixture(t);
  const add=()=>mutate({action:"addProject",thread,folder:other});
  add();
  const target={project:other,taskId:snapshot(thread,other).tasks[0].id};
  assert.throws(()=>control("intervene",first,{...target,project,controlRevision:0}),/not found/);
  control("intervene",first,{...target,controlRevision:0});
  mutate({action:"revokeProject",thread,folder:other});
  assert.deepEqual(listSessions().map(r=>r.project),[project]);
  assert.throws(()=>control("renewControl",first,target),/revoked/);
  add();
  assert.throws(()=>control("renewControl",first,target),/changed/);
  assert.equal(snapshot(thread,other).tasks[0].control.state,"agent");
});

test("independent HTTP clients race for control and reconnect without exposing the capability",async t=>{
  const {thread,project,taskId,state}=await fixture(t);
  process.env.DECK_MANAGED_WORKER="1";
  // Load the real Next handler in-process with its server-only condition.
  const hooks=registerHooks({
    resolve(name,context,next) {
      if (name.startsWith("@/")) return next(new URL("../src/"+name.slice(2)+".ts",import.meta.url).href,context);
      if (name==="server-only") return next(name,{...context,conditions:[...context.conditions,"react-server"]});
      return next(name,context);
    },
  });
  const route=await import("../src/app/api/residents/route.ts").finally(()=>hooks.deregister());
  function client(token) {
    const headers={host:"localhost","x-agent-deck":"1","x-deck-controller":token};
    return {
      get:(query="thread="+thread)=>route.GET(new Request("http://localhost/api/residents?"+query,{headers})),
      post:body=>route.POST(new Request("http://localhost/api/residents",{
        headers,method:"POST",body:JSON.stringify({thread,project,taskId,controlRevision:1,...body}),
      })),
    };
  }
  const tab=randomUUID(),a=client(tab),b=client(randomUUID());
  const start={action:"intervene",controlRevision:0};
  const results=await Promise.all([a.post(start),b.post(start)]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  const winner=results[0].ok ? a : b, loser=winner===a ? b : a;
  assert.equal((await (await winner.get()).json()).tasks[0].control.mine,true);
  assert.equal((await (await loser.get()).json()).tasks[0].control.mine,false);
  const list=await loser.get("view=sessions");
  assert.equal(list.headers.get("cache-control"),"no-store");
  assert.equal((await list.json())[0].taskId,taskId);
  const send={action:"send",prompt:"review",requestId:randomUUID(),expectedRoutes:[{id:thread,provider:"codex",model:""}],
    permissions:state().agents[0].permissions,runner:"exec",reasoning:"auto"};
  assert.equal((await loser.post({...send,controller:tab})).status,409);
  assert.equal((await winner.post(send)).status,200);
  assert.equal((await winner.post(send)).status,200);
  assert.equal(state().turns.length,1);
  assert.equal((await client(randomUUID()).post(send)).status,409);
  assert.equal((await winner.post({action:"returnControl"})).status,409);
  assert.equal((await winner.post({action:"stop",id:state().turns[0].id})).status,200);
  assert.equal((await winner.post({action:"returnControl"})).status,200);
  assert.equal((await loser.post({...send,requestId:randomUUID()})).status,409);
});

test("session summaries hide automatically generated delegation briefs",async t=>{
  const {thread,project,taskId,mutate,listSessions}=await fixture(t);
  const id=mutate({action:"create",profile:{name:"Helper",provider:"codex",model:"",folder:project,
    instructions:"",memory:"",routine:"",intervalMinutes:0}});
  mutate({action:"delegate",thread,taskId,requestId:randomUUID(),prompt:"private brief",
    expectedRoutes:[{id,provider:"codex",model:""}]});
  assert.equal(listSessions().length,3);
  assert.ok(!JSON.stringify(listSessions()).includes("private brief"));
});

test("resume chat releases only an expired empty hold and leaves pending messages intact",async t=>{
  const {control,send,first,second,state,dataDir,ControlConflict}=await fixture(t);
  const expire=()=>{
    const db=new DatabaseSync(join(dataDir,"state.sqlite"));
    db.exec("UPDATE session_controls SET expires=0");
    db.close();
  };
  control("intervene",first,{controlRevision:0});
  assert.throws(()=>control("resumeChat",second),ControlConflict);
  expire();
  control("resumeChat",second);
  assert.equal(state().tasks[0].control.state,"agent");
  assert.throws(()=>control("resumeChat",first),ControlConflict);
  send("wait for me",{}, {controlRevision:2});
  control("intervene",first,{controlRevision:2});
  expire();
  assert.throws(()=>control("resumeChat",second,{controlRevision:3}),ControlConflict);
  assert.equal(state().turns.at(-1).status,"queued");
  assert.equal(state().tasks[0].control.state,"expired");
});

test("task history survives restart and preserves the project, checkpoint and completed chat",async t=>{
  const {thread,project,other,send,mutate,state,taskId,listSessions}=await fixture(t);
  mutate({action:"addProject",thread,folder:other});
  const id=mutate({action:"newTask",title:"Launch",thread,project});
  const organize=(change,extra={})=>mutate({action:"organizeTask",change,thread,id,project,...extra});
  const row=()=>listSessions().find(s=>s.taskId===id);
  assert.equal(row().general,0);
  assert.equal(listSessions().find(s=>s.taskId===taskId).general,1);
  assert.throws(()=>organize("pin",{project:other}),/not found/);
  assert.throws(()=>organize("pin",{project:undefined}),/not found/);
  assert.throws(()=>organize("archive",{id:taskId}),/General/);
  assert.throws(()=>organize("rename",{id:taskId,title:"New",expectedTitle:"General"}),/General/);
  organize("pin",{id:taskId});
  assert.equal(state().tasks[0].pinned,1);
  organize("unpin",{id:taskId});
  assert.equal(state().tasks[0].pinned,0);
  const requestId=randomUUID();
  send("/status",{taskId:id,requestId});
  const initial=state();
  const saved=initial.tasks[1];
  mutate({...saved,action:"checkpoint",progress:"Review ready"});
  const prior=state().tasks[1];
  organize("pin");
  assert.equal(row().pinned,1);
  assert.throws(()=>organize("rename",{title:"general",expectedTitle:"Launch"}),/distinct/);
  assert.throws(()=>organize("rename",{title:" ",expectedTitle:"Launch"}),/Invalid title/);
  organize("rename",{title:"Release",expectedTitle:"Launch"});
  assert.throws(()=>organize("rename",{title:"Stale",expectedTitle:"Launch"}),/name changed/);
  assert.throws(()=>mutate({...prior,action:"checkpoint"}),/Task changed/);
  organize("archive");
  send("/status",{taskId:id,requestId});
  assert.throws(()=>organize("pin"),/Restore/);
  assert.equal(row().archived,1);
  assert.equal(row().pinned,0);
  const restarted=await import("./residents.mjs?"+randomUUID());
  const next=restarted.snapshot(thread,project);
  assert.deepEqual({...next.tasks[1]},{...prior,revision:prior.revision+1,title:"Release",archived:1});
  assert.deepEqual(next.turns,initial.turns);
  organize("restore");
  assert.equal(row().archived,0);
  organize("archive");
  send("Check release",{taskId:id});
  assert.equal(row().archived,0);
  assert.throws(()=>organize("archive"),/pending turns/);
  assert.throws(()=>organize("rename",{title:"Other",expectedTitle:"Release"}),/pending turns/);
});

test("pending helpers keep parents visible and a custom name can replace a masked brief",async t=>{
  const {thread,project,mutate,listSessions,state,snapshot}=await fixture(t);
  const id=mutate({action:"newTask",thread,project,title:"Research"});
  const helper=mutate({action:"create",profile:{name:"Helper",provider:"codex",model:"",folder:project,
    instructions:"",memory:"",routine:"",intervalMinutes:0}});
  const archive=()=>mutate({action:"organizeTask",thread,project,id,change:"archive"});
  archive();
  mutate({action:"delegate",thread,taskId:id,requestId:randomUUID(),prompt:"private helper brief",
    expectedRoutes:[{id:helper,provider:"codex",model:""}]});
  assert.equal(state().tasks[1].archived,0);
  assert.throws(archive,/pending delegations/);
  const {childTaskId,turnId}=state().delegations[0];
  const row=()=>listSessions().find(s=>s.taskId===childTaskId);
  const child=snapshot(helper).tasks[1];
  mutate({...child,action:"checkpoint",progress:"Reviewing"});
  assert.ok(!row().title.includes("private helper brief"));
  mutate({action:"stop",id:turnId});
  archive();
  const change={action:"organizeTask",thread:helper,project,id:childTaskId};
  mutate({...change,change:"rename",expectedTitle:row().title,title:"Follow-up"});
  assert.equal(row().title,"Follow-up");
  mutate({...change,change:"archive"});
  mutate({action:"retry",id:turnId});
  assert.equal(row().archived,0);
  assert.equal(state().tasks[1].archived,0);
});

test("history migration preserves old tasks, queued turns and their checkpoints",async t=>{
  const {thread,project,send,state,mutate,dataDir,listSessions}=await fixture(t);
  const taskId=mutate({action:"newTask",thread,project,title:"Migrate",objective:"Keep working"});
  send("test upgrade",{taskId});
  const prior=state();
  const db=new DatabaseSync(join(dataDir,"state.sqlite"));
  try {
    db.exec("ALTER TABLE tasks DROP COLUMN pinned; ALTER TABLE tasks DROP COLUMN archived; ALTER TABLE tasks DROP COLUMN renamed;");
  } finally { db.close(); }
  assert.deepEqual(state().tasks,prior.tasks);
  assert.deepEqual(state().turns,prior.turns);
  assert.equal(listSessions().find(row=>row.taskId===taskId).status,"queued");
});
