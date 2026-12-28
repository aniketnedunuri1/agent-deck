import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { restricted } from "./resident-permissions.mjs";
import { runTurn } from "./resident-provider.mjs";

async function fixture(t,dailyLimit=null) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),"deck-access-")));
  const before=process.env;
  t.after(()=>{process.env=before;rmSync(root,{recursive:true,force:true});});
  const folder=join(root,"project"),other=join(root,"other");
  mkdirSync(folder);
  mkdirSync(other);
  const git=(...args)=>execFileSync("git",args,{cwd:folder,stdio:"pipe"});
  git("init","-q");
  writeFileSync(join(folder,"README"),"baseline");
  git("add","README");
  git("-c","user.name=Fixture","-c","user.email=test@example.invalid","commit","-qm","initial");
  symlinkSync(process.execPath,join(root,"node"));
  symlinkSync(new URL("./fixtures/fake-app-server.mjs",import.meta.url),join(root,"codex"));
  symlinkSync(execFileSync("which",["git"],{encoding:"utf8"}).trim(),join(root,"git"));
  process.env={HOME:root,CODEX_HOME:root,PATH:root,DECK_RESIDENTS_DIR:join(root,"state")};
  writeFileSync(join(root,"auth.json"),JSON.stringify({auth_mode:"chatgpt",tokens:{access_token:"fake",account_id:"workspace"}}));
  const {mutate,snapshot,runWorker}=await import("./residents.mjs?"+randomUUID());
  const base={provider:"codex",model:"mock-model",folder,instructions:"",memory:"",routine:"",intervalMinutes:0,dailyLimit};
  const permissions={...restricted,files:"write"};
  const thread=mutate({action:"create",profile:{...base,name:"Forge",runner:"native",permissions}});
  const state=()=>snapshot(thread);
  const taskId=state().tasks[0].id;
  const access=()=>state().agents.find(a=>a.id===thread).access[0];
  const set=patch=>mutate({action:"folderAccess",thread,access:{...access(),...patch}});
  const send=(prompt,opts={})=>mutate({action:"send",thread,taskId,project:folder,runner:"native",permissions,
    prompt,requestId:randomUUID(),accessRevision:access().revision,writeApproval:{taskId,cwd:folder,prompt,remember:true},...opts});
  async function drain(provider,verify) {
    const stop=new AbortController();
    const worker=runWorker(provider,{verify,signal:stop.signal,tickMs:5,availableMemory:()=>2**32});
    try {
      const timeout=AbortSignal.timeout(15000);
      while (state().capacity.queued || state().capacity.running) await sleep(10,undefined,{signal:timeout});
    } finally { stop.abort(); await worker; }
  }
  return {root,thread,folder,base,other,send,mutate,snapshot,state,set,access,drain,permissions};
}

test("folder settings constrain the profile, invalidate stale clients and never follow a revoked path",async t=>{
  const {thread,folder,other,state,access,set,send,mutate,permissions}=await fixture(t);
  assert.deepEqual(access(),{folder,files:"write",verify:false,internet:false,revision:0});
  assert.throws(()=>set({folder:other,internet:true}),/approved/);
  assert.throws(()=>set({verify:"true"}),/permissions/);
  send("Work");
  set({files:"read"});
  assert.equal(state().turns[0].status,"stopped");
  assert.equal(state().writeGrant,null);
  assert.throws(()=>set({revision:0,internet:true}),/changed/);
  assert.throws(()=>send("stale write"),/Permissions/);
  assert.throws(()=>send("stale read",{permissions:restricted,accessRevision:0}),/changed/);
  set({files:"write"});
  assert.throws(()=>mutate({action:"retry",permissions,runner:"native",id:state().turns[0].id,
    accessRevision:access().revision}),/changed/);
  const add=()=>mutate({action:"addProject",thread,folder:other});
  add();
  set({folder:other,revision:0,internet:true});
  assert.equal(access().internet,false);
  mutate({action:"revokeProject",thread,folder:other});
  add();
  assert.equal(state().agents[0].access[1].internet,false);
});

test("folder internet opts into live public search for this task only; commands remain sandboxed",async t=>{
  const {root,send,set,state,drain}=await fixture(t);
  set({internet:true,files:"read"});
  send("Read the README",{permissions:restricted,writeApproval:undefined});
  await drain(runTurn);
  assert.equal(state().turns[0].error,"");
  const args=JSON.parse(readFileSync(join(root,"native-calls.jsonl"),"utf8").split("\n")[0]).args;
  assert.ok(args.includes('web_search="live"'));
  assert.ok(args.includes("permissions.deck-read.network.enabled=false"));
  set({internet:false});
  assert.equal(state().tasks[0].native.state,"blocked");
});

for (const [result,limit,attempts] of [["blocked",null,1],["failed",null,2],["failed",1,1],["passed",null,1]]) {
  test("automatic verification "+result+" with daily limit "+limit,async t=>{
    const {send,folder,state,set,drain}=await fixture(t,limit);
    set({verify:true,internet:true});
    send("Implement the change");
    let calls=0;
    await drain(async input=>{
      if (calls) assert.ok(input.previousChecks.output.includes("[redacted]"));
      writeFileSync(join(input.agent.folder,"test.txt"),String(++calls));
      return "Proposed changes";
    },async ({cwd,internet})=>{
      assert.notEqual(cwd,folder);
      assert.equal(internet,true);
      return {status:result,summary:"Checks "+result,output:"token=private"};
    });
    assert.equal(calls,attempts,JSON.stringify(state().turns));
    assert.equal(state().turns.length,attempts);
    for (const turn of state().turns) {
      assert.equal(turn.answer,"Proposed changes");
      assert.equal(turn.status,result==="passed"?"completed":"failed");
      assert.equal(turn.verification.status,result);
      assert.doesNotMatch(turn.verification.output,/private/);
    }
    assert.ok(!existsSync(join(folder,"test.txt")));
  });
}

test("unchanged chat avoids repeated builds and concurrent edits invalidate verification",async t=>{
  const {send,set,state,drain}=await fixture(t);
  set({verify:true});
  let checks=0;
  const check=async({cwd})=>{
    if (++checks===2) writeFileSync(join(cwd,"late.txt"),"changed during verification");
    return {status:"passed",summary:"Checks passed"};
  };
  send("Edit");
  await drain(async({agent})=>{
    writeFileSync(join(agent.folder,"changes.txt"),"work");
    return "Edited";
  },check);
  const trusted={writeApproval:undefined,writeGrant:state().writeGrant};
  send("hi",trusted);
  await drain(async()=>"Hi",check);
  assert.equal(checks,1);
  assert.equal(state().turns.at(-1).status,"completed");
  send("Run tests",trusted);
  await drain(async()=>"Checking",check);
  assert.equal(checks,2);
  assert.equal(state().turns.at(-1).verification.status,"blocked");
});

test("Commando reviews the exact Forge route; one isolated repair returns a linked passing result",async t=>{
  const {base,thread,mutate,folder,set,drain,send,state,snapshot}=await fixture(t);
  const lead=mutate({action:"create",profile:{...base,name:"Commando"}});
  const parent=()=>snapshot(lead);
  send("Review project");
  mutate({action:"stop",id:state().turns[0].id});
  mutate({action:"send",thread:lead,prompt:"Propose work",requestId:randomUUID()});
  await drain(()=>"\x60\x60\x60forge-brief\nImplement the change\n\x60\x60\x60");
  const request={action:"assignForge",thread:lead,project:folder,taskId:parent().tasks[0].id,requestId:randomUUID(),
    prompt:"Implement the change",route:parent().forge,sourceTurnId:parent().turns[0].id};
  set({verify:true});
  assert.throws(()=>mutate(request),/Review Forge/);
  mutate({...request,route:parent().forge});
  let count=0;
  await drain(input=>{
    assert.equal(input.agent.id,thread);
    writeFileSync(join(input.agent.folder,"README"),"edited "+(++count));
    return "Edited";
  },async()=>({status:count===1?"failed":"passed",summary:"Test run",output:"assertion"}));
  assert.equal(count,2,JSON.stringify(state().turns));
  assert.equal(state().turns.at(-1).verification.status,"passed");
  assert.ok(parent().delegations.some(link=>link.turnId===state().turns.at(-1).id && link.status==="completed"));
  assert.equal(readFileSync(join(folder,"README"),"utf8"),"baseline");
});
