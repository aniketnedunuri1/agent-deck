import assert from "node:assert/strict";
import { existsSync, readdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { fixtureServer } from "./fixtures/resident-http.mjs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { runOutbound } from "./resident-outbound.mjs";

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(),"deck-outbound-")));
  const folder = mkdtempSync(join(root,"project-"));
  t.after(()=>rmSync(root,{force:true,recursive:true}));
  const env = {
    DECK_WORKSPACE:folder, DECK_WORKER_TOKEN:"a".repeat(43),
    DECK_WORKER_URL:"http://127.0.0.1:4329",
  };
  function work(id) {
    const agent = {id:"agent-"+id,folder,provider:"codex",model:"pinned"};
    const task = {id:"task-"+id, thread:agent.id};
    const turn = {id,thread:agent.id,agent:agent.id,taskId:task.id,provider:"codex",model:"pinned",status:"running",local:0};
    return {agent,task,turn};
  }
  const stop = new AbortController();
  const calls = [], requests = [];
  const run = (handle, perform=async()=>"done", overrides={}) => runOutbound({
    env, tickMs:2, availableMemory:()=>2**32, signal:AbortSignal.any([stop.signal,AbortSignal.timeout(5000)]),
    runTurn:input=>{calls.push(input.turn.id);return perform(input);},
    fetch:async(url,options)=>{
      const body = JSON.parse(options.body);
      requests.push(body);
      const response = await handle(body);
      if (response instanceof Response) return response;
      return Response.json({work:[],cancel:[],sequence:body.sequence,...response});
    },
    ...overrides,
  });
  return {root,env,work,stop,calls,requests,run};
}

test("a loopback worker prefers the credential file, streams progress and acknowledges the exact poll snapshot",async t=>{
  const {root,env,work,calls,run}=fixture(t);
  const sent=[], token="z".repeat(43);
  env.DECK_WORKER_TOKEN_FILE=join(root,"credential");
  writeFileSync(env.DECK_WORKER_TOKEN_FILE,token+"\n",{mode:0o600});
  const deferred = Promise.withResolvers();
  const origin=await fixtureServer(t,async(req,res)=>{
    let raw="";
    for await (const chunk of req) raw+=chunk;
    const body=JSON.parse(raw);
    sent.push({body,path:req.url,authorization:req.headers.authorization});
    if (body.sequence===2) {
      // Job A completes after this poll is sent, before the reply arrives.
      deferred.resolve("finished");
      await sleep(10);
    }
    if (body.sequence===3) {
      req.socket.destroy(); // Uncertain result delivery. Repeat the receipt, never the model call.
      return;
    }
    if (body.sequence===5) return res.writeHead(403).end("revoked");
    res.end(JSON.stringify({
      sequence:body.sequence, cancel:body.sequence===2 ? ["b"]:[],
      work:body.sequence===1 ? [work("a"),work("b")] : [work("a")],
    }));
  });
  env.DECK_WORKER_URL=origin;
  await assert.rejects(run(null,async({turn,signal,onActivity,onUsage})=>{
    onActivity("Reading files");
    if (turn.id==="a") {
      onUsage({inputTokens:12,outputTokens:2});
      return deferred.promise;
    }
    await sleep(4000,undefined,{signal});
  },{fetch:globalThis.fetch}),/403/);
  assert.deepEqual(calls,["a","b"]);
  assert.equal(sent.length,5);
  assert.ok(sent.every(r=>r.path==="/api/residents/worker" && r.authorization==="Bearer "+token &&
    r.body.owner===sent[0].body.owner && r.body.workspace===env.DECK_WORKSPACE &&
    r.body.availableMemory===2**32 && !JSON.stringify(r.body).includes(token)));
  const polls=sent.map(r=>r.body.jobs);
  assert.deepEqual(polls[0],[]);
  assert.match(polls[1][0].activity,/Reading files/);
  assert.ok(!polls[1][0].result);
  assert.equal(polls[2][0].result.answer,"finished");
  assert.equal(polls[2][0].result.inputTokens,12);
  assert.equal(polls[2][1].result.error,"Stopped");
  assert.deepEqual(polls[2],polls[3]);
  assert.deepEqual(polls[4],[]);
});

test("network failures, stale replies, revocation and host sleep stop active turns before lease takeover",async t=>{
  for (const failure of ["network","stale","sleep","revoked","replaced"]) {
    const {work,run,calls}=fixture(t);
    let now=0, aborted=false;
    await assert.rejects(run(({sequence})=>{
      if (sequence===1) return {work:[work("a")]};
      if (failure==="revoked") return new Response(null,{status:403});
      if (failure==="replaced") return new Response(null,{status:409});
      if (failure==="stale") return {sequence:1,work:[work("b")]};
      if (failure==="network") {
        now+=4000;
        throw Error("offline");
      }
      now+=21_000;
      return {work:[work("b")]};
    },async({signal})=>{
      try { await sleep(4000,undefined,{signal}); }
      finally { aborted=signal.aborted; }
    },{now:()=>now}),/expired|acknowledgement|403|409/);
    assert.deepEqual(calls,["a"]);
    assert.ok(aborted);
  }
});

test("invalid credentials, worker origins, workspace and runtime drift fail before calling a provider",async t=>{
  const {work,run,env,calls,requests}=fixture(t);
  const exposed = join(env.DECK_WORKSPACE,"worker.token");
  writeFileSync(exposed,"a".repeat(43),{mode:0o600});
  for (const patch of [
    {DECK_WORKER_TOKEN_FILE:exposed},
    {DECK_WORKER_TOKEN:"short"}, {DECK_WORKSPACE:"relative"},
    {DECK_WORKER_URL:"http://127.0.0.1:4329/other"}, {DECK_WORKER_URL:"https://example.test:4329"},
    {DECK_WORKER_URL:"http://127.0.0.1:4329?secret"}, {DECK_WORKER_URL:"http://user@127.0.0.1:4329"},
    {NODE_USE_ENV_PROXY:"1"},
  ]) {
    await assert.rejects(run(null,undefined,{env:{...env,...patch}}),/credential|WORKSPACE|WORKER_URL|proxy/);
  }
  assert.deepEqual(requests,[]);
  for (const patch of [
    a=>{a.agent.folder=tmpdir();}, a=>{a.turn.provider="compatible";},
    a=>{a.turn.model="other";}, a=>{a.turn.taskId="unrelated";}, a=>{a.turn.local=1;},
  ]) {
    const bad=work("a");
    patch(bad);
    await assert.rejects(run(()=>({work:[bad]})),/workspace|runtime/);
  }
  assert.deepEqual(calls,[]);
});

test("quota holds, output limits, shutdown and independent jobs survive a transient service error",async t=>{
  const {work,run,stop,calls,requests}=fixture(t);
  let aborted=false;
  await run(({sequence})=>{
    if (sequence===1) return {work:[work("a"),work("b")]};
    if (sequence===2) return new Response(null,{status:503});
    if (sequence===3) return {work:[work("c")]};
    stop.abort();
  },async({turn,signal,onActivity})=>{
    if (turn.id==="a") throw Object.assign(Error("q".repeat(2500)),{code:"PROVIDER_LIMIT"});
    if (turn.id==="b") {
      for (let i=0;i<50;i++) onActivity("Checking workspace files");
      return "x".repeat(101000);
    }
    try { await sleep(4000,undefined,{signal}); }
    finally { aborted=signal.aborted; }
  });
  assert.deepEqual(calls,["a","b","c"]);
  assert.deepEqual(requests[1].jobs,requests[2].jobs);
  const [a,b]=requests[2].jobs;
  assert.equal(a.result.retryAfterMs,300000);
  assert.equal(a.result.error.length,2000);
  assert.equal(b.result.answer.length,101000);
  assert.equal(b.activity.length,1500);
  assert.equal(b.result.inputTokens,null);
  assert.ok(aborted);
});

test("outbound workers refuse elevated profile or turn permissions before invoking a provider",async t=>{
  for (const key of ["agent","turn"]) {
    const {work,run,calls}=fixture(t);
    const item=work("elevated");
    item[key].permissions={config:"isolated",files:"write",mcp:"restricted",servers:[]};
    await assert.rejects(run(()=>({work:[item]})),/Permissions/);
    assert.deepEqual(calls,[]);
  }
});

test("snapshot workspace never opens the shared project and is removed after reply",async t=>{
  const {root,env,work,stop,run}=fixture(t);
  env.DECK_OUTBOUND_WORKER="1";
  env.DECK_PROJECTS_DIR=mkdtempSync(join(root,"catalog-"));
  const item=work("question");
  Object.assign(item.turn,{snapshotOnly:true,permissions:{files:"read",config:"isolated",mcp:"restricted",servers:[]}});
  let folder;
  await run(body=>{
    assert.equal(body.snapshotQuestions,true);
    if (body.sequence===1) return {work:[item]};
    if (body.jobs[0]?.result) stop.abort();
    return {};
  },input=>{
    folder=input.agent.folder;
    assert.notEqual(folder,env.DECK_WORKSPACE);
    assert.deepEqual(readdirSync(folder),[]);
    return "From the snapshot";
  });
  assert.ok(folder);
  assert.equal(existsSync(folder),false);
});

test("an oversized encoded worker reply fails explicitly instead of sending a partial brief",async t=>{
  const {work,run,stop,requests}=fixture(t);
  await run(({sequence})=>{
    if (sequence===1) return {work:[work("a")]};
    stop.abort();
  },async()=>"🙂".repeat(220000));
  const {answer,error}=requests[1].jobs[0].result;
  assert.equal(answer,"");
  assert.match(error,/delivery size/);
});
