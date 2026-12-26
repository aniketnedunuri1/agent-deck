import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { workerRequest } from "./resident-broker.mjs";

async function fixture(t) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(),"resident-broker-")));
  const workspace = mkdtempSync(path.join(root,"repo-"));
  const file = path.join(root,"credential");
  const token = randomBytes(32).toString("base64url");
  writeFileSync(file,token,{mode:0o600});
  const before = process.env;
  process.env = {DECK_WORKSPACE:workspace, DECK_MANAGED_WORKER:"1", DECK_OUTBOUND_WORKER:"1",
    DECK_RESIDENTS_DIR:root, DECK_WORKER_TOKEN_FILE:file, DECK_HOST:"one.example",
    DECK_RESIDENT_HOSTS:"https://two.example,https://two.example/,http://other,https://u:p@hidden,https://one.example,https://host/path"};
  t.after(()=>{process.env=before;rmSync(root,{recursive:true,force:true});});
  const load = ()=>import("./residents.mjs?"+randomUUID());
  const api = await load();
  const create = name=>api.mutate({action:"create",profile:{name,provider:"codex",model:"pinned",instructions:"",
    memory:"private "+name,routine:"",folder:"",intervalMinutes:0}});
  const send = (thread,prompt="Review tests")=>api.mutate({action:"send",requestId:randomUUID(),thread,prompt});
  const first = {workspace,owner:randomUUID(),sequence:1,jobs:[],availableMemory:8*1024**3};
  const poll = (body=first,headers={},now=Date.now())=>{
    const data = JSON.stringify(body);
    return workerRequest(new Request("http://127.0.0.1:4329/api/residents/worker",{
      method:"POST",body:data,headers:{host:"127.0.0.1:4329",authorization:"Bearer "+token,
        "content-length":String(Buffer.byteLength(data)),...headers},
    }),value=>api.exchangeWorker(value,now));
  };
  return {...api,load,file,create,send,first,poll};
}

test("outbound access is opt-in, authenticated per poll, revocable and scoped to one workspace", async t=>{
  const {snapshot,create,send,first,poll,file,runWorker}=await fixture(t);
  const id=create("Reader");
  send(id);
  assert.deepEqual(snapshot().host,{name:"one.example",outbound:true,links:["https://two.example"]});
  assert.ok(!JSON.stringify(snapshot(id)).includes(file));
  await assert.rejects(runWorker(()=>assert.fail()),/Outbound/);
  for (const headers of [{authorization:""},{authorization:"Bearer "+"x".repeat(43)},
    {host:"one.example"},{origin:"http://127.0.0.1:4329"},{"tailscale-user-login":"user"}]) {
    assert.equal((await poll(first,headers)).status,403);
  }
  assert.equal((await poll(first,{"content-length":"9900000"})).status,413);
  assert.equal((await poll({...first,jobs:[null]})).status,400);
  assert.equal((await poll({...first,workspace:"/tmp"})).status,409);
  process.env.DECK_MANAGED_WORKER="0";
  assert.equal((await poll()).status,403);
  process.env.DECK_MANAGED_WORKER="1";
  assert.equal(snapshot().capacity.queued,1);
  const {work}=await (await poll()).json();
  assert.equal(work[0].turn.effort,"medium");
  assert.equal(work[0].agent.folder,first.workspace);
  assert.equal((await poll()).status,409);
  assert.equal((await poll({...first,owner:randomUUID()})).status,409);
  writeFileSync(file,randomBytes(32).toString("base64url"));
  assert.equal((await poll({...first,sequence:2})).status,403);
  assert.equal(snapshot(id).agents[0].runsToday,1);
});

test("sleep, web restart, lost deliveries and stale worker results never replay a provider job",async t=>{
  const {exchangeWorker,load,create,send,snapshot,first}=await fixture(t);
  const a=create("First"), b=create("Second");
  send(a); send(a,"continue"); send(b);
  const now=Date.now();
  assert.deepEqual(exchangeWorker({...first,availableMemory:0},now).work,[]);
  assert.equal(snapshot().capacity.memoryLimited,true);
  const {work}=exchangeWorker({...first,sequence:2},now+1000);
  assert.equal(work.length,2);
  const result={answer:"reviewed",error:"",durationMs:25,inputTokens:12,outputTokens:5};
  const jobs=[{id:work[0].turn.id,activity:"Checked tests",result}];
  // One launch was lost. Only the first result arrived. Its next turn is eligible.
  const restarted=await load();
  const next=restarted.exchangeWorker({...first,sequence:3,jobs},now+2000);
  assert.equal(next.work.length,1);
  assert.equal(next.work[0].task.latestAnswer,"reviewed");
  assert.match(snapshot(b).turns[0].error,/lost delivery/);
  const inFlight={id:next.work[0].turn.id,activity:"Inspecting files"};
  // First completion acknowledgement lost. The same completion is a no-op.
  assert.deepEqual(exchangeWorker({...first,sequence:4,jobs:[...jobs,inFlight]},now+3000).work,[]);
  assert.equal(snapshot(a).turns[1].activity,inFlight.activity);
  assert.equal(snapshot(a).tasks[0].revision,1);
  assert.equal(exchangeWorker({...first,sequence:5,jobs:[inFlight]},now+25000),undefined);
  const replacement={...first,owner:randomUUID()};
  assert.deepEqual(restarted.exchangeWorker(replacement,now+25000).work,[]);
  assert.equal(exchangeWorker({...first,sequence:6,jobs:[{...inFlight,result}]},now+26000),undefined);
  assert.match(snapshot(a).turns[1].error,/interrupted/);
  assert.equal(snapshot(a).tasks[0].latestTurnId,work[0].turn.id);
  assert.equal(snapshot(a).agents[0].runsToday,2);
});

test("outbound cancellation and provider holds preserve group order and budgets",async t=>{
  const {exchangeWorker,create,mutate,send,snapshot,first}=await fixture(t);
  const a=create("A"), b=create("B");
  const room=mutate({action:"group",name:"Review",members:[a,b]});
  send(room); send(b,"independent");
  const now=Date.now();
  const {work}=exchangeWorker(first,now);
  assert.deepEqual(work.map(w=>w.turn.thread),[room,b]);
  assert.equal(work[0].agent.memory,"");
  const jobs=work.map(w=>({id:w.turn.id,activity:"Reading"}));
  mutate({action:"stop",id:jobs[0].id});
  assert.deepEqual(exchangeWorker({...first,sequence:2,jobs},now+1000).cancel,[jobs[0].id]);
  const result={answer:"",error:"Limit",durationMs:11,inputTokens:null,outputTokens:null,retryAfterMs:60000};
  assert.deepEqual(exchangeWorker({...first,sequence:3,jobs:jobs.map(j=>({...j,result}))},now+2000).work,[]);
  assert.deepEqual(snapshot(room).turns.map(t=>t.status),["stopped","queued"]);
  assert.equal(snapshot(b).agents[1].providerLimitedUntil,now+62000);
  for (let i=1;i<=6;i++) {
    const response=exchangeWorker({...first,sequence:i+3},now+2000+i*10000);
    assert.equal(response.work.length,Number(i===6));
  }
});

test("real loopback polls run independent simulated providers and retry a lost acknowledgement",async t=>{
  const {create,send,snapshot,exchangeWorker}=await fixture(t);
  const {runOutbound}=await import("./resident-outbound.mjs");
  const a=create("A"), b=create("B");
  send(a); send(b);
  let lost=false;
  const server=createServer(async (req,res)=>{
    let data="";
    for await (const chunk of req) data+=chunk;
    const reply=await workerRequest(new Request("http://"+req.headers.host+req.url,{
      headers:req.headers,body:data,method:"POST",
    }),exchangeWorker);
    if (!lost && JSON.parse(data).jobs.some(j=>j.result)) {
      lost=true;
      return res.destroy();
    }
    res.writeHead(reply.status).end(await reply.text());
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>{server.closeAllConnections();server.close();});
  const calls=[];
  const stop=new AbortController();
  process.env.DECK_WORKER_URL="http://127.0.0.1:"+server.address().port;
  const runner=runOutbound({signal:stop.signal,tickMs:15,availableMemory:()=>4*1024**3,
    runTurn:async({turn,onActivity,onUsage})=>{
      calls.push(turn.agent);
      onActivity("Reading files");
      onUsage({inputTokens:23,outputTokens:4});
      await sleep(40);
      return "Reply "+turn.agent;
    }});
  try {
    const timeout=AbortSignal.timeout(5000);
    while (!lost || snapshot().capacity.running) await Promise.race([sleep(15,undefined,{signal:timeout}),runner]);
    await sleep(60);
    assert.deepEqual(calls,[a,b]);
    for (const id of calls) {
      const [turn]=snapshot(id).turns;
      assert.equal(turn.answer,"Reply "+id);
      assert.match(turn.activity,/Reading files/);
      assert.equal(turn.outputTokens,4);
    }
  } finally {
    stop.abort();
    await runner;
  }
});

test("outbound installations reject a queue under the checkout and never reserve a local worker",async t=>{
  const {first,create,send,needsWorker,load}=await fixture(t);
  send(create("Reader"));
  assert.equal(needsWorker({reserve:true}),false);
  process.env.DECK_RESIDENTS_DIR=first.workspace;
  const misconfigured=await load();
  assert.throws(()=>misconfigured.snapshot(),/outside the workspace/);
});

test("outbound macOS pressure paces concurrent starts and never bypasses critical holds",async t=>{
  const {create,send,poll,first,snapshot}=await fixture(t);
  for (const name of ["A","B","C"]) send(create(name));
  const time=Date.now();
  assert.equal((await poll({...first,pressure:"unknown"})).status,400);
  const sample=async(sequence,pressure,jobs=[])=>{
    const response=await poll({...first,sequence,pressure,jobs},{},time+sequence*1000);
    return (await response.json()).work;
  };
  assert.deepEqual(await sample(1,"critical"),[]);
  const firstBatch=await sample(2,"elevated");
  assert.equal(firstBatch.length,1);
  const jobs=[{id:firstBatch[0].turn.id,activity:"Running"}];
  assert.equal((await sample(3,"elevated",jobs)).length,1);
  assert.deepEqual(snapshot().capacity,{running:2,queued:1,memoryLimited:false,pressure:"elevated"});
});
