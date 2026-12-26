import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

async function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(),"resident-delegation-"));
  const before = process.env;
  process.env = {DECK_RESIDENTS_DIR:root};
  t.after(()=>{
    process.env = before;
    rmSync(root,{recursive:true,force:true});
  });
  const {snapshot,mutate,runWorker} = await import("./residents.mjs?" + randomUUID());
  const folder = mkdtempSync(path.join(root,"project-"));
  const elsewhere = mkdtempSync(path.join(root,"other-"));
  const base = {name:"Helper",provider:"codex",model:"first",folder,
    instructions:"",memory:"",routine:"",intervalMinutes:0,dailyLimit:null};
  const create = overrides=>mutate({action:"create",profile:{...base,...overrides}});
  const edit = (id,overrides)=>mutate({action:"edit",id,profile:{...base,...overrides}});
  const thread = create({name:"Lead",memory:"confidential notes"});
  const taskId = mutate({action:"newTask",thread,title:"Private review",objective:"Private objective"});
  const brief = (...helpers)=>({
    action:"delegate",thread,taskId,requestId:randomUUID(),prompt:"Review README",
    expectedRoutes:helpers.map(id=>{
      const {provider,model}=snapshot().agents.find(a=>a.id===id);
      return {id,provider,model};
    }),
  });
  const links = (id=thread)=>snapshot(id).delegations;
  const drain = async provider=>{
    const calls=[];
    const stop=new AbortController();
    const work=runWorker(async input=>{
      calls.push(input);
      return provider ? provider(input) : "done";
    },{signal:stop.signal,tickMs:4,availableMemory:()=>8*1024**3});
    try {
      const timeout=AbortSignal.timeout(5000);
      while (snapshot().capacity.queued || snapshot().capacity.running) await sleep(5,undefined,{signal:timeout});
    } finally {
      stop.abort();
      await work;
    }
    return calls;
  };
  return {snapshot,mutate,thread,taskId,links,brief,create,edit,elsewhere,drain};
}

test("a reviewed brief creates independent helper tasks once without forwarding private context or answers",async t=>{
  const {snapshot,mutate,thread,taskId,links,brief,create,drain}=await fixture(t);
  const a=create({memory:"own notes"}), b=create({provider:"claude"});
  mutate({action:"send",thread,taskId,prompt:"Private question",requestId:randomUUID()});
  await drain(()=>"Private answer");
  const sourceTurnId=snapshot(thread).turns[0].id;
  mutate({action:"remember",thread,sourceTurnId,text:"Private fact"});
  const request=brief(a,b);
  assert.equal(mutate(request),thread);
  mutate(request);
  assert.equal(links().length,2);
  assert.equal(snapshot(a).tasks.length,2);
  assert.deepEqual(links(a),[links()[0]]);
  assert.ok(links().every(link=>link.available && link.parentTaskId===taskId && link.status==="queued"));
  assert.throws(()=>mutate({...request,prompt:"different"}),/already used/);
  assert.throws(()=>mutate({...request,expectedRoutes:brief(b,a).expectedRoutes}),/already used/);

  const calls=await drain(({agent,onActivity})=>{
    onActivity("Reading files");
    return "Reply by "+agent.id;
  });
  assert.deepEqual(calls.map(c=>[c.agent.id,c.turn.effort,c.agent.memory]),[[a,"medium","own notes"],[b,"",""]]);
  for (const call of calls) {
    assert.equal(call.turn.prompt,request.prompt);
    assert.deepEqual(call.history,[]);
    assert.deepEqual(call.facts,[]);
    assert.doesNotMatch(JSON.stringify(call),/Private|confidential/);
  }
  assert.ok(links().every(link=>link.status==="completed" && link.activity.includes("Reading files")));
  assert.equal(snapshot(thread).turns.length,1);
  assert.equal(snapshot(thread).tasks[1].latestTurnId,sourceTurnId);
  mutate(request);
  assert.equal(snapshot().capacity.queued,0);
  const initial=links(a)[0];
  mutate({action:"send",thread:a,taskId:initial.childTaskId,prompt:"Follow up",requestId:randomUUID()});
  await drain();
  assert.deepEqual(links(a),[initial]);
});

test("delegations are atomic, limited to one level and capped even when retrying stopped attempts",async t=>{
  const {snapshot,mutate,thread,links,brief,create,edit,elsewhere}=await fixture(t);
  const a=create(), b=create(), c=create(), d=create(), other=create({folder:elsewhere});
  const room=mutate({action:"group",name:"Group",members:[a,b]});
  assert.throws(()=>mutate({...brief(a),thread:room,taskId:snapshot(room).tasks[0].id}),/direct/);
  assert.throws(()=>mutate(brief(thread)),/distinct/);
  assert.throws(()=>mutate(brief(a,a)),/distinct/);
  assert.throws(()=>mutate(brief()),/1–3/);
  assert.throws(()=>mutate(brief(a,b,c,d)),/1–3/);
  assert.throws(()=>mutate(brief(a,other)),/workspace/);
  assert.throws(()=>mutate({...brief(a),prompt:"/status"}),/status/);
  assert.throws(()=>mutate({...brief(a),prompt:"Delete the file"}),/Read-only/);
  const stale=brief(a,b);
  edit(b,{provider:"claude"});
  assert.throws(()=>mutate(stale),/changed/);
  assert.equal(snapshot(a).tasks.length,1);
  assert.deepEqual(links(),[]);
  mutate(brief(a));
  const first=links(a)[0];
  assert.throws(()=>mutate({...brief(b),thread:a,taskId:first.childTaskId}),/again/);
  assert.throws(()=>mutate(brief(a)),/already/);
  assert.throws(()=>edit(thread,{folder:elsewhere}),/pending/);
  mutate({action:"stop",id:first.turnId});
  mutate(brief(b,c,d));
  assert.throws(()=>mutate(brief(a)),/three/);
  assert.throws(()=>mutate({action:"retry",id:first.turnId}),/three/);
  assert.equal(snapshot(a).turns.length,1);
  mutate({action:"stop",id:links(d)[0].turnId});
  mutate({action:"retry",id:first.turnId});
  const retry=links(a)[0];
  assert.notEqual(retry.turnId,first.turnId);
  assert.equal(retry.status,"queued");
  mutate({action:"stop",id:retry.turnId});
  mutate({action:"retry",id:retry.turnId});
  assert.equal(links(a)[0].turnId,snapshot(a).turns[2].id);
  assert.throws(()=>mutate({action:"retry",id:first.turnId}),/three/);
  assert.equal(snapshot().capacity.queued,3);
});

test("links stay in their original workspace and retries require both participants there",async t=>{
  const {mutate,thread,links,brief,create,edit,elsewhere}=await fixture(t);
  const helper=create();
  mutate(brief(helper));
  const initial=links()[0];
  mutate({action:"stop",id:initial.turnId});
  edit(thread,{folder:elsewhere});
  assert.deepEqual(links(),[]);
  assert.equal(links(helper)[0].available,false);
  assert.throws(()=>mutate({action:"retry",id:initial.turnId}),/project/);
  edit(thread,{});
  edit(helper,{folder:elsewhere});
  assert.deepEqual(links(helper),[]);
  assert.equal(links()[0].available,false);
  edit(helper,{});
  assert.equal(links()[0].available,true);
});

test("a mixed helper request cannot bypass CLI only or switch a selected provider",async t=>{
  const {mutate,snapshot,create,brief,links}=await fixture(t);
  const set=cliOnly=>mutate({action:"settings",settings:{...snapshot().settings,cliOnly}});
  set(false);
  const cli=create(), api=create({provider:"compatible"});
  const mixed={...brief(cli,api),prompt:"Compare these two drafts"};
  set(true);
  assert.throws(()=>mutate(mixed),/CLI only/);
  assert.equal(snapshot(cli).tasks.length,1);
  assert.deepEqual(links(),[]);
  set(false);
  mutate(mixed);
  assert.equal(snapshot(api).turns[0].provider,"compatible");
  assert.equal(snapshot(api).turns[0].effort,"");
});
