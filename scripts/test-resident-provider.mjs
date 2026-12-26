import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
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
  const server = createServer(async (req,res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push({url:req.url, authorization:req.headers.authorization, ...JSON.parse(body)});
    if (requests.length === 3) { res.writeHead(401).end("secret token"); return; }
    if (requests.length === 4) { res.writeHead(429, {"Retry-After":"120"}).end("secret token"); return; }
    res.end(JSON.stringify({choices:[{message:{content:"OK"}}]}));
  });
  await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
  const before = process.env;
  process.env = {...before, DECK_MODEL_URL:"http://127.0.0.1:"+server.address().port+"/v1/", DECK_MODEL_KEY:"example-key"};
  t.after(() => { server.close(); process.env=before; });
  const data = input();
  assert.equal(await runTurn(data),"OK");
  const [request] = requests;
  assert.equal(request.url,"/v1/chat/completions");
  assert.equal(request.authorization,"Bearer example-key");
  assert.equal(request.model,"example-v1");
  assert.match(request.messages[0].content,/private notes/);
  assert.match(JSON.stringify(request.messages),/private context/);
  assert.doesNotMatch(JSON.stringify(request.messages),/shared answer/);
  data.turn.thread = "team";
  data.turn.taskId = "room-task";
  data.task = {id:"room-task",thread:"team",objective:"Review together",folder:"/private/path"};
  data.history[1].taskId = "room-task";
  data.facts = [{thread:"team",sourceTurnId:"source",text:"private fact"}];
  await runTurn(data);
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
  process.env = {...before, PATH:tmp};
  t.after(async () => { process.env=before; await rm(tmp,{recursive:true,force:true}); });
  const data = input("codex");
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
  process.env = {...before, PATH:tmp};
  t.after(async () => { process.env=before; await rm(tmp,{recursive:true,force:true}); });
  const run = async (id, event, stderr="", code=1) => {
    await writeFile(path.join(tmp,id), `#!${process.execPath}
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

test("CLI providers use restricted tools, no saved chat and isolated reply files", async t => {
  const tmp = await mkdtemp(path.join(os.tmpdir(),"test-provider-"));
  const before = process.env;
  process.env = {...before, PATH:tmp+":"+process.env.PATH, DECK_MODEL_KEY:"should not reach CLI"};
  t.after(async () => { process.env=before; await rm(tmp,{recursive:true,force:true}); });
  for (const id of ["codex","claude"]) {
    const exe = path.join(tmp,id);
    await writeFile(exe, `#!/usr/bin/env node
      let input = "";
      process.stdin.on("data", chunk => input+=chunk);
      process.stdin.on("end", () => {
        if (process.env.DECK_MODEL_KEY || !input.includes("private notes")) process.exit(1);
        const args=process.argv.slice(2);
        const result=JSON.stringify(args);
        if(args[0]==="exec") require("node:fs").writeFileSync(args[args.indexOf("--output-last-message")+1],result);
        else console.log(JSON.stringify({type:"result", result}));
      });
    `);
    await chmod(exe,0o700);
    const args = JSON.parse(await runTurn(input(id)));
    assert.ok(args.includes("example-v1"));
    if (id==="codex") {
      assert.ok(args.includes("read-only") && args.includes("--ephemeral"));
    } else {
      assert.ok(args.includes("Read,Glob,Grep") && args.includes("--no-session-persistence"));
    }
  }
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
