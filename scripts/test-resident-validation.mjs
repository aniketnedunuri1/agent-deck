import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { codexHelp } from "./fixtures/codex-help.mjs";
import { codexFailureCategory, runAgent } from "./agent-runner.mjs";
import { runTurn } from "./resident-provider.mjs";

function fixture(t) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(),"validation-")));
  const before = process.env;
  const directory = path.join(root,"run");
  process.env = {HOME:root,CODEX_HOME:root,PATH:root,TMPDIR:root,DECK_RESIDENTS_DIR:directory};
  t.after(()=>{
    process.env = before;
    rmSync(root,{recursive:true,force:true});
  });
  const cli = (...args)=>JSON.parse(execFileSync(process.execPath,
    [path.join(import.meta.dirname,"resident-validation.mjs"),...args],
    {encoding:"utf8",stdio:"pipe",env:{...process.env}}));
  return {root,directory,cli};
}

test("validation requires a new local directory and explicit model, and queues nothing",async t=>{
  const {directory,cli} = fixture(t);
  assert.throws(()=>cli("prepare",directory),/Pin a Codex model/);
  process.env.DECK_WORKSPACE = directory;
  assert.throws(()=>cli("prepare",directory,"example"),/local host/);
  delete process.env.DECK_WORKSPACE;
  cli("prepare",directory,"example");
  assert.throws(()=>cli("prepare",directory,"other"),/EEXIST/);
  const {snapshot,needsWorker} = await import("./residents.mjs?"+randomUUID());
  assert.equal(needsWorker(),false);
  assert.equal(snapshot().settings.cliOnly,true);
  assert.equal(snapshot().agents.length,2);
  const {model,results} = cli("report",directory);
  assert.equal(model,"example");
  assert.equal(results.length,8);
  assert.ok(results.every(row=>row.status==="missing"));
  const extra = path.join(directory,"project","scripts","AGENTS.md");
  writeFileSync(extra,"Additional instructions");
  assert.throws(()=>cli("report",directory),/project changed/);
  rmSync(extra);
  writeFileSync(path.join(directory,"project",".nvmrc"),"20");
  assert.throws(()=>cli("report",directory),/project changed/);
});

test("paired Fresh CLI runs preserve ratings, unknown usage, local status and scope",t=>exercise(t,runTurn));

test("Fresh CLI failures expose fixed diagnostics and never accept a failed turn's answer",async t=>{
  const {root} = fixture(t);
  const last = path.join(root,"reply");
  const run = (event,stderr="",code=1)=>{
    writeFileSync(path.join(root,"codex"),`#!${process.execPath}
      console.log(JSON.stringify(${JSON.stringify(event)}));
      console.error(${JSON.stringify(stderr)});
      require("node:fs").writeFileSync(${JSON.stringify(last)},"private answer");
      process.exitCode=${code};
    `,{mode:0o700});
    return runAgent({agent:"codex",resident:true,review:true,cwd:root,last,
      prepare:()=>"fixture",stopped:()=>false,onActivity(){}});
  };
  for (const [category,event,stderr,code] of [
    ["model",{type:"turn.failed",error:{code:"model_not_found",message:"private model"}},"",0],
    ["login",{type:"error",message:"401 Unauthorized private account"}],
    ["configuration",{},"error: unexpected argument 'private option'"],
    ["sandbox",{},"failed to initialize sandbox at /private/path"],
    ["connection",{},"error sending request for url (private endpoint)"],
    ["limit",{},"429 Too Many Requests private"],
    ["unknown",{type:"turn.failed"},"private",0],
    ["unknown",{type:"item.completed",item:{type:"command_execution",aggregated_output:"login required"}},"private"],
  ]) {
    await assert.rejects(run(event,stderr,code),error=>{
      assert.doesNotMatch(error.message,/private/);
      assert.equal(codexFailureCategory(error.message),category);
      return true;
    });
  }
});

test("one failed Setup A stays unrated with seven missing attempts and no raw diagnostic",async t=>{
  const {directory,cli} = fixture(t);
  const {cases} = cli("prepare",directory,"example");
  const {snapshot,mutate,runWorker,needsWorker} = await import("./residents.mjs?"+randomUUID());
  const thread = snapshot().agents[0].id;
  const taskId = snapshot(thread).tasks.find(task=>task.title===cases[0].title).id;
  mutate({action:"send",thread,taskId,prompt:cases[0].prompt,requestId:randomUUID()});
  const stop = new AbortController();
  let calls = 0;
  const worker = runWorker(()=>{
    calls++;
    throw Error("Codex lacks --example. Update the worker CLI. private detail");
  },{tickMs:5,availableMemory:()=>8*1024**3,signal:stop.signal});
  try {
    const timeout = AbortSignal.timeout(5000);
    while (snapshot().capacity.queued || snapshot().capacity.running) await sleep(10,undefined,{signal:timeout});
  } finally {
    stop.abort();
    await worker;
  }
  const {results,nonLocalTurns,ratedPairs} = cli("report",directory);
  assert.equal(nonLocalTurns,1);
  assert.deepEqual(ratedPairs,[]);
  assert.equal(calls,1);
  assert.equal(needsWorker(),false);
  assert.equal(results[0].status,"failed");
  assert.equal(results[0].failure,"capability check");
  assert.equal(results[0].quality,"unrated");
  assert.equal(results[0].inputTokens,"unknown");
  assert.equal(results[0].outputTokens,"unknown");
  assert.equal(results[0].quotaChange,"unknown");
  assert.deepEqual(results.slice(1).map(row=>row.status),Array(7).fill("missing"));
  assert.doesNotMatch(JSON.stringify(results),/private detail|--example/);
});

test("worker records the paired measurements independently of CLI availability",t=>exercise(t,input=>{
  assert.deepEqual(input.history,[]);
  assert.equal(input.agent.permissions.files,"read");
  assert.equal(input.turn.model,"example");
  input.onUsage({inputTokens:0});
  return "private answer "+(input.turn.effort || "provider default");
}));

async function exercise(t,provider) {
  const {root,directory,cli} = fixture(t);
  writeFileSync(path.join(root,"config.toml"),'model="ignored"\nmodel_reasoning_effort="high"');
  writeFileSync(path.join(root,"codex"),`#!${process.execPath}
    const fs = require("node:fs");
    const args = process.argv.slice(2);
    if (args.includes("--help")) console.log(${JSON.stringify(codexHelp)});
    else {
      const value = flag=>args[args.indexOf(flag)+1];
      const policy=args.find(arg=>arg.startsWith("permissions.deck-read.filesystem="));
      if (args.includes("--sandbox") || value("--model")!=="example" ||
          !args.includes('default_permissions="deck-read"') ||
          !args.includes("permissions.deck-read.network.enabled=false") ||
          !policy?.includes('":project_roots"="read"') || policy.includes('":root"') ||
          !args.includes("--ignore-user-config") || !args.includes("--ephemeral")) process.exit(1);
      const input = fs.readFileSync(0,"utf8");
      if (input.includes("private answer")) process.exit(1);
      const effort = args.includes("--effort") ? value("--effort") : "provider default";
      fs.writeFileSync(value("--output-last-message"),"private answer "+effort);
      console.log(JSON.stringify({type:"turn.completed",usage:{input_tokens:0}}));
    }`,{mode:0o700});
  const {cases} = cli("prepare",directory,"example");
  const {mutate,snapshot,runWorker} = await import("./residents.mjs?"+randomUUID());
  const {agents,personal} = snapshot();
  const send = ({title,prompt,config})=>{
    const agent = agents.find(a=>a.permissions.config===config);
    const task = snapshot(agent.id).tasks.find(row=>row.title===title);
    mutate({action:"send",requestId:randomUUID(),thread:agent.id,taskId:task.id,
      prompt,permissions:agent.permissions,expectedPersonal:personal,
      reasoning:task.reasoning,expectedRoutes:[agent]});
  };
  cases.forEach(send);
  send({...cases[0],prompt:"/status"});
  const stop = new AbortController();
  let calls = 0;
  const worker = runWorker(input=>{calls++;return provider(input);},
    {tickMs:5,availableMemory:()=>8*1024**3,signal:stop.signal});
  try {
    const timeout = AbortSignal.timeout(10000);
    while (snapshot().capacity.queued || snapshot().capacity.running) await sleep(10,undefined,{signal:timeout});
  } finally {
    stop.abort();
    await worker;
  }
  assert.equal(calls,8);
  const turns = agents.flatMap(agent=>snapshot(agent.id).turns).filter(turn=>!turn.local);
  for (const turn of turns) {
    assert.equal(turn.answer,"private answer "+(turn.effort || "provider default"),turn.error);
  }
  mutate({action:"rate",id:turns[0].id,rating:1});
  mutate({action:"rate",id:turns[1].id,rating:-1});
  const {results,nonLocalTurns,ratedPairs} = cli("report",directory);
  assert.equal(nonLocalTurns,8);
  assert.deepEqual(ratedPairs,[["Setup A","Setup B"]]);
  assert.deepEqual(results.map(r=>r.effort),["low","medium","low","medium","high","medium","provider default","high"]);
  assert.deepEqual(results.slice(0,3).map(r=>r.quality),["helpful","needs work","unrated"]);
  assert.ok(results.every(r=>r.status==="completed" && r.durationMs>=0 && r.inputTokens===0 &&
    r.outputTokens==="unknown" && r.quotaChange==="unknown"));
  assert.doesNotMatch(JSON.stringify(results),/private answer|Inspect files only/);
  const thread = agents[0].id;
  const task = snapshot(thread).tasks.find(row=>row.title==="Setup B");
  mutate({action:"checkpoint",thread,id:task.id,title:task.title,revision:task.revision,
    progress:"private context",evidence:"",decisions:"",nextActions:""});
  const edited = cli("report",directory);
  assert.deepEqual(edited.ratedPairs,[]);
  const changed = edited.results[1];
  assert.equal(changed.status,"mismatch");
  assert.doesNotMatch(JSON.stringify(changed),/private context/);
  send(cases[0]);
  const duplicate = cli("report",directory);
  assert.equal(duplicate.nonLocalTurns,9);
  assert.equal(duplicate.results[0].status,"multiple attempts");
  mutate({action:"remember",thread,sourceTurnId:turns[0].id,text:"private reviewer fact"});
  const withFact = cli("report",directory);
  assert.equal(withFact.results[2].status,"mismatch");
  assert.equal(withFact.results[7].status,"completed");
  assert.doesNotMatch(JSON.stringify(withFact),/private reviewer fact/);
}

test("a changed prompt cannot count as a matching evaluation",async t=>{
  const {directory,cli} = fixture(t);
  cli("prepare",directory,"example");
  const {snapshot,mutate} = await import("./residents.mjs?"+randomUUID());
  const thread = snapshot().agents[0].id;
  const taskId = snapshot(thread).tasks.find(task=>task.title==="Setup A").id;
  mutate({action:"send",thread,taskId,prompt:"List something else",requestId:randomUUID()});
  assert.equal(cli("report",directory).results[0].status,"mismatch");
});

test("resident CLI survives the standalone mission deadline",async t=>{
  const {root}=fixture(t);
  const last=path.join(root,"reply");
  writeFileSync(path.join(root,"codex"),`#!${process.execPath}
    require("node:fs").writeFileSync(${JSON.stringify(last)},"finished");
  `,{mode:0o700});
  t.mock.timers.enable({apis:["setTimeout"]});
  const result=runAgent({agent:"codex",resident:true,review:true,cwd:root,last,
    prepare:()=>"fixture",stopped:()=>false});
  // Resume after prepare() and advance the clock while the child is active.
  await Promise.resolve();
  t.mock.timers.tick(3600000);
  assert.equal(await result,"finished");
});
