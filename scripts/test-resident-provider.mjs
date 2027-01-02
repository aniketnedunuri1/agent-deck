import { codexHelp } from "./fixtures/codex-help.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fixtureServer } from "./fixtures/resident-http.mjs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { runTurn } from "./resident-provider.mjs";
import { cloudAllowed } from "../src/lib/server/cloud-access.ts";

function input(provider = "compatible") {
  return {
    agent: {id:"a", name:"Scout", instructions:"Research", memory:"private notes", folder:os.tmpdir()},
    agentNames: {b:"Forge"},
    turn: {thread:"a", prompt:"Anything else?", provider, model:"example-v1"},
    history: [
      {thread:"a", prompt:"Private question", answer:"private context", status:"completed"},
      {thread:"team", agent:"b", prompt:"Group question", answer:"shared answer", status:"completed"},
    ],
    signal: new AbortController().signal, onActivity() {},
  };
}

test("compatible endpoint gets bounded, thread-specific context and the selected model", async t => {
  const requests = [];
  const origin = await fixtureServer(t,async (req,res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push({url:req.url, authorization:req.headers.authorization, ...JSON.parse(body)});
    if (requests.length === 3) { res.writeHead(401).end("secret token"); return; }
    if (requests.length === 4) { res.writeHead(429, {"Retry-After":"120"}).end("secret token"); return; }
    const usage = requests.length === 1 ? {prompt_tokens:12, completion_tokens:0} : {prompt_tokens:-1, completion_tokens:"42"};
    res.end(JSON.stringify({choices:[{message:{content:"OK"}}], usage}));
  });
  const before = process.env;
  process.env = {...before, DECK_MODEL_URL:origin+"/v1/", DECK_MODEL_KEY:"example-key"};
  t.after(() => { process.env=before; });
  const data = input();
  const counts = [];
  data.onUsage = usage => counts.push(usage);
  data.turn.effort = "low";
  await assert.rejects(runTurn(data), /requires Codex/);
  data.turn.effort = "";
  data.turn.local = 1;
  await assert.rejects(runTurn(data), /Local lookups/);
  data.turn.local = 0;
  data.history.push({...data.history[0], local:1, answer:"local only"});
  assert.equal(await runTurn(data),"OK");
  assert.deepEqual(counts,[{inputTokens:12, outputTokens:0}]);
  const [request] = requests;
  assert.equal(request.url,"/v1/chat/completions");
  assert.equal(request.authorization,"Bearer example-key");
  assert.equal(request.model,"example-v1");
  assert.match(request.messages[0].content,/private notes/);
  assert.match(JSON.stringify(request.messages),/private context/);
  assert.doesNotMatch(JSON.stringify(request.messages),/shared answer|local only/);
  data.turn.thread = "team";
  data.turn.taskId = "room-task";
  data.task = {id:"room-task",thread:"team",objective:"Review together",folder:"/private/path"};
  data.history[1].taskId = "room-task";
  data.facts = [{thread:"team",sourceTurnId:"source",text:"private fact"}];
  await runTurn(data);
  assert.equal(counts.length,1);
  assert.doesNotMatch(JSON.stringify(requests[1]),/private/);
  assert.match(JSON.stringify(requests[1]),/Forge: shared answer/);
  assert.match(requests[1].messages[0].content,/Review together/);
  await assert.rejects(runTurn(data),{message:"Model endpoint returned HTTP 401. Check the configured endpoint, credentials and model ID."});
  await assert.rejects(runTurn(data),{code:"PROVIDER_LIMIT", retryAfterMs:120000, message:/^Provider quota .*retrying\.$/});
  process.env.DECK_MODEL_URL = "http://example.com";
  await assert.rejects(runTurn(data),/HTTPS/);
  data.signal = AbortSignal.abort();
  await assert.rejects(runTurn(data),{name:"AbortError"});
});

test("task checkpoints and sourced facts survive the history window and CLI changes", async t => {
  const tmp = await mkdtemp(path.join(os.tmpdir(),"test-checkpoint-"));
  const before = process.env;
  process.env = {...before, HOME:tmp, CODEX_HOME:tmp, PATH:tmp};
  t.after(async () => { process.env=before; await rm(tmp,{recursive:true,force:true}); });
  const data = input("codex");
  data.agent.name = "Forge";
  data.turn.taskId = "task-one";
  data.task = {
    id:"task-one", thread:"a", title:"Review", objective:"Original goal", progress:"Inspected",
    evidence:"E".repeat(2000)+"overflow", decisions:"Pick a date", nextActions:"Follow up",
    latestTurnId:"answer-id", latestAnswer:"A".repeat(1500)+"overflow", project:"/private/path",
  };
  data.facts = [
    {thread:"other", sourceTurnId:"excluded", text:"unrelated"},
    ...Array.from({length:17}, (_, i) => ({thread:"a",sourceTurnId:"source-"+i,text:"F".repeat(500)+"overflow"})),
  ];
  const row = {thread:"a",taskId:"task-one",status:"completed",prompt:"Question",answer:"Answer"};
  data.history.push(...Array.from({length:35}, (_, i) => ({...row,answer:"response-"+i+"."})),
    {...row,taskId:"task-two",answer:"unrelated"},
    {...row,thread:"other",answer:"unrelated"},
    {...row,status:"failed",answer:"unrelated"});
  for (const provider of ["codex","claude"]) {
    await writeFile(path.join(tmp,provider), `#!${process.execPath}
      if (process.argv.includes("--help")) { console.log(${JSON.stringify(codexHelp)}); process.exit(); }
      const fs = require("node:fs");
      const result = fs.readFileSync(0, "utf8");
      const args = process.argv;
      if(args.includes("--output-last-message")) fs.writeFileSync(args[args.indexOf("--output-last-message")+1],result);
      else console.log(JSON.stringify({type:"result", result}));
    `, {mode:0o700});
    data.turn.provider = provider;
    data.turn.model = provider+"-v2";
    const prompt = await runTurn(data);
    for (const value of ["task-one","Original goal","Inspected","Pick a date","Follow up","answer-id",
      "E".repeat(2000),"A".repeat(1500),"source-0","source-15","F".repeat(500),"response-5.","response-34."]) {
      assert.ok(prompt.includes(value));
    }
    assert.doesNotMatch(prompt,/overflow|source-16|response-4\.|unrelated|private context|private\/path/);
    assert.match(prompt,/Lead with the result or blocker/);
    assert.match(prompt,/does not create a Mission/);
    assert.ok(prompt.endsWith("user: Anything else?"));
  }
  data.task.thread = "other";
  assert.doesNotMatch(await runTurn(data),/Original goal/);
  data.task.thread = "a";
  data.task.id = "task-two";
  assert.doesNotMatch(await runTurn(data),/Original goal/);
});

test("CLI quota failures are sanitized and ordinary tool output cannot trigger a cooldown", async t => {
  const tmp = await mkdtemp(path.join(os.tmpdir(),"test-limits-"));
  const before = process.env;
  process.env = {...before, HOME:tmp, CODEX_HOME:tmp, PATH:tmp};
  t.after(async () => { process.env=before; await rm(tmp,{recursive:true,force:true}); });
  const run = async (id, event, stderr="", code=1) => {
    await writeFile(path.join(tmp,id), `#!${process.execPath}
      if (process.argv.includes("--help")) { console.log(${JSON.stringify(codexHelp)}); process.exit(); }
      console.log(JSON.stringify(${JSON.stringify(event)}));
      console.error(${JSON.stringify(stderr)});
      process.exitCode = ${code};
    `, {mode:0o700});
    return runTurn(input(id));
  };
  const limited = {code:"PROVIDER_LIMIT", message:/^Provider quota .*retrying\.$/};
  await assert.rejects(run("codex",{type:"turn.failed",error:{message:"You've hit your usage limit. secret"}}),limited);
  await assert.rejects(run("codex",{type:"turn.failed",error:{code:"insufficient_quota"}}),limited);
  await assert.rejects(run("codex",{type:"error",message:"Rate limit exceeded. secret"}),limited);
  await assert.rejects(run("codex",{},"ERROR: 429 Too Many Requests. secret"),limited);
  await assert.rejects(run("claude",{type:"rate_limit_event",rate_limit_info:{status:"rejected"}}),limited);
  await assert.rejects(run("claude",{type:"result",is_error:true,result:"rate_limit_error. secret"}, "", 0),limited);
  await assert.rejects(run("codex",{type:"item.completed",item:{type:"command_execution",aggregated_output:"quota exceeded"}},"Login required"),/Login required/);
  assert.equal(await run("claude",{type:"result",result:"Rate limit exceeded"}, "", 0),"Rate limit exceeded");
});

test("CLI providers restrict tools and credentials, use isolated reply files and report token counts", async t => {
  const tmp = await mkdtemp(path.join(os.tmpdir(),"test-provider-"));
  const before = process.env;
  const keys = ["DECK_MODEL_KEY", "DECK_WORKER_TOKEN", "CODEX_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK"];
  process.env = {...before, HOME:tmp, CODEX_HOME:tmp, PATH:tmp, ...Object.fromEntries(keys.map(key => [key,"secret"]))};
  t.after(async () => { process.env=before; await rm(tmp,{recursive:true,force:true}); });
  for (const id of ["codex","claude"]) {
    const exe = path.join(tmp,id);
    await writeFile(exe, `#!${process.execPath}
      if (process.argv.includes("--help")) { console.log(${JSON.stringify(codexHelp+"\n  -i, --image <FILE>...")}); process.exit(); }
      let input = "";
      process.stdin.on("data", chunk => input+=chunk);
      process.stdin.on("end", () => {
        if (process.argv.includes("--image") && require("node:fs").readFileSync(process.argv[process.argv.indexOf("--image")+1]).toString("hex")!=="89504e470d0a1a0a") process.exit(1);
        if (${JSON.stringify(keys)}.some(key => process.env[key]) || !input.includes("private notes")) process.exit(1);
        const args=process.argv.slice(2);
        const result=JSON.stringify(args);
        const usage={input_tokens:22, output_tokens:31};
        if(args[0]==="exec") {
          require("node:fs").writeFileSync(args[args.indexOf("--output-last-message")+1],result);
          console.log(JSON.stringify({type:"turn.completed", usage}));
        } else console.log(JSON.stringify({type:"result", result, usage}));
      });
    `, {mode:0o700});
    const counts = [];
    const args = JSON.parse(await runTurn({...input(id), onUsage:usage => counts.push(usage)}));
    assert.deepEqual(counts,[{inputTokens:22, outputTokens:31}]);
    assert.ok(args.includes("example-v1"));
    assert.ok(!args.includes("--effort"));
    if (id==="codex") {
      const imageTurn=input("codex");
      const images=["data:image/png;base64,iVBORw0KGgo="];
      const sent=JSON.parse(await runTurn({...imageTurn,sharedProject:true,
        turn:{...imageTurn.turn,source:"user",images}}));
      assert.ok(sent.includes("--image"));
      await assert.rejects(readFile(sent[sent.indexOf("--image")+1]),{code:"ENOENT"});
      assert.ok(args.includes('default_permissions="deck-read"') && args.includes("--ephemeral"));
      assert.ok(args.includes("--no-subagents") && args.includes("--ignore-user-config"));
      assert.equal(args[args.indexOf("--web-search")+1],"disabled");
      assert.ok(args.some((flag, i) => flag==="--disable" && args[i+1]==="multi_agent_v2"));
    } else {
      assert.ok(args.includes("Read,Glob,Grep") && args.includes("--no-session-persistence"));
      assert.ok(args.includes("--restricted") && args.includes("--safe-mode"));
    }
  }
});

test("Codex effort uses one cached local capability check and never falls back", async t => {
  const tmp = await mkdtemp(path.join(os.tmpdir(),"test-effort-"));
  const before = process.env;
  process.env = {HOME:tmp, CODEX_HOME:tmp, PATH:tmp};
  t.after(async () => { process.env=before; await rm(tmp,{recursive:true,force:true}); });
  const stub = help => writeFile(path.join(tmp,"codex"), `#!${process.execPath}
    const fs = require("node:fs");
    const args = process.argv.slice(2);
    if (args.join(" ") === "sandbox --help") { console.log(${JSON.stringify(codexHelp)}); }
    else if (args.join(" ") === "exec --help") {
      fs.appendFileSync(__dirname+"/log","probe ");
      console.log(${JSON.stringify(help)});
    } else {
      fs.appendFileSync(__dirname+"/log","turn ");
      fs.writeFileSync(args[args.indexOf("--output-last-message")+1],args[args.indexOf("--effort")+1]);
    }
  `,{mode:0o700});
  const run = (effort, id="codex") => {
    const data = input(id);
    data.turn.effort = effort;
    return runTurn(data);
  };
  await stub("Old CLI. See --effort in newer versions.\n  --effort-summary <choice>");
  await assert.rejects(run("max"), /Invalid reasoning effort/);
  await assert.rejects(run("high","claude"), /requires Codex/);
  await assert.rejects(run("medium"), /lacks --effort/);
  assert.equal(await readFile(path.join(tmp,"log"),"utf8"),"probe ");
  await stub(codexHelp);
  const levels=["low","medium","high"];
  assert.deepEqual(await Promise.all(levels.map(level => run(level))), levels);
  assert.equal(await readFile(path.join(tmp,"log"),"utf8"),"probe probe turn turn turn ");
});

test("private cloud only accepts the configured login and origin, preview only loopback", t => {
  const before = process.env;
  process.env = {...before, DECK_WORKSPACE:"/tmp", DECK_LOGIN:"a@example.com", DECK_HOST:"deck.example"};
  t.after(()=>{process.env=before;});
  const headers = {"x-agent-deck":"1",host:"deck.example",origin:"https://deck.example","tailscale-user-login":"a@example.com"};
  const ok = (extra={}) => cloudAllowed(new Request("http://localhost",{headers:{...headers,...extra}}));
  assert.ok(ok());
  assert.ok(!ok({"tailscale-user-login":"b@example.com"}));
  assert.ok(!ok({origin:"https://attacker.example"}));
  assert.ok(!ok({"x-agent-deck":""}));
  delete process.env.DECK_LOGIN;
  delete process.env.DECK_HOST;
  process.env.DECK_PREVIEW="1";
  assert.ok(!ok());
  delete headers["tailscale-user-login"];
  assert.ok(ok({host:"localhost:4329",origin:"http://localhost:4329"}));
});

test("CLI updates distinguish searches and edits without exposing arguments or reasoning", async()=>{
  const {agentStream,workLabel}=await import("./agent-runner.mjs");
  const lines=[];
  const decode=agentStream("codex",{onActivity:(kind,op)=>lines.push(workLabel(kind,op))});
  for (const item of [{type:"reasoning",text:"private"},{type:"command_execution",command:"rg private"},
      {type:"file_change",changes:["private"]},{type:"command_execution",command:"npm test"}]) {
    decode(JSON.stringify({type:"item.started",item})+"\n");
  }
  assert.deepEqual(lines,["Searching for relevant files and text","Editing workspace files","Running tests or checks"]);
});

test("quiet runs report elapsed time and stop updating after completion", async t=>{
  const {executeTurn}=await import("./resident-execution.mjs");
  t.mock.timers.enable({apis:["Date","setInterval"],now:0});
  const events=[];
  await executeTurn({},new AbortController(),async({onActivity})=>{
    onActivity("Reading files");
    t.mock.timers.tick(30000);
    return "done";
  },Date.now,line=>events.push(line));
  t.mock.timers.tick(60000);
  assert.equal(events.length,2);
  assert.match(events[1],/30s elapsed/);
});

test("Cloud progress identifies named checks without command arguments, output or private messages",async()=>{
  const {agentStream}=await import("./agent-runner.mjs");
  const {progressTracker,safeProgress}=await import("./resident-progress.mjs");
  const events=[];
  const decode=agentStream("codex",{onActivity(){},onProgress:progressTracker(value=>events.push(safeProgress(value)))});
  const emit=(item,type="item.completed")=>decode(JSON.stringify({type,item})+"\n");
  emit({type:"reasoning",text:"private thought"});
  emit({type:"agent_message",phase:"final_answer",text:"not ready"});
  emit({type:"agent_message",phase:"commentary",text:"Using /home/person/secret"});
  assert.equal(events.length,0);
  emit({type:"agent_message",phase:"commentary",text:"Checking the phone layout"});
  const item={type:"command_execution",id:"a",command:"/bin/bash -lc 'timeout 120 npm run test:shared > /tmp/log'"};
  emit(item,"item.started");
  assert.equal(events.at(-1).checks[0].state,"running");
  emit({...item,exit_code:1,aggregated_output:"hidden shell text\nℹ pass 12\nℹ fail 1\n"});
  assert.deepEqual(events.at(-1),{note:"Checking the phone layout",checks:[{label:"Shared browser tests",state:"failed",pass:12,fail:1}]});
  emit({...item,command:"npm run build",exit_code:0});
  assert.equal(events.at(-1).checks[1].label,"Build");
  assert.doesNotMatch(JSON.stringify(events),/hidden|tmp|secret|private|not ready/);
});

test("long resident turns can finish or be stopped after both former deadlines",async t=>{
  const {executeTurn}=await import("./resident-execution.mjs");
  t.mock.timers.enable({apis:["Date","setInterval","setTimeout"],now:0});
  for (const stop of [false,true]) {
    const controller=new AbortController();
    const events=[];
    const result=await executeTurn({},controller,async({signal})=>{
      t.mock.timers.tick(3600000);
      signal.throwIfAborted();
      if (stop) controller.abort(Error("Stopped"));
      return "finished";
    },Date.now,line=>events.push(line));
    assert.equal(result.durationMs,3600000);
    assert.equal(result.answer,stop ? "" : "finished");
    assert.equal(result.error,stop ? "Stopped" : "");
    assert.match(events.at(-1),/3600s elapsed/);
    const count=events.length;
    t.mock.timers.tick(60000);
    assert.equal(events.length,count);
  }
});
