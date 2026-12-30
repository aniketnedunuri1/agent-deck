import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import test from "node:test";
import { personalSkillNames, prepareSkills } from "./resident-skills.mjs";
import { runNative } from "./resident-native.mjs";
import { runTurn } from "./resident-provider.mjs";
import { restricted } from "./resident-permissions.mjs";

async function fixture(t, profile={}) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),"deck-stdio-")));
  const before=process.env;
  t.after(()=>{process.env=before;rmSync(root,{recursive:true,force:true});});
  const folder=join(root,"project");
  const home=join(root,"codex-home");
  mkdirSync(folder);
  mkdirSync(home);
  // No fallback to another executable, login or API if the fixture fails.
  symlinkSync(process.execPath,join(root,"node"));
  symlinkSync(new URL("./fixtures/fake-app-server.mjs",import.meta.url),join(root,"codex"));
  process.env={HOME:root,CODEX_HOME:home,DECK_RESIDENTS_DIR:join(root,"data"),PATH:root,
    OPENAI_API_KEY:"PRIVATE_FIXTURE_DATA",DECK_MODEL_KEY:"PRIVATE_FIXTURE_DATA"};
  const auth=account_id=>writeFileSync(join(home,"auth.json"),JSON.stringify({
    auth_mode:"chatgpt",tokens:{access_token:"FAKE_ACCESS_TOKEN",account_id},
  }));
  auth("workspace");
  writeFileSync(join(home,"config.toml"),'model="mock-personal"\nmodel_reasoning_effort="low"');
  const mode=options=>writeFileSync(join(root,"native-mode.json"),JSON.stringify(options));
  const log=join(root,"native-calls.jsonl");
  const calls=method=>existsSync(log) ? readFileSync(log,"utf8").trim().split("\n")
    .map(line=>JSON.parse(line)).filter(item=>item.method===method) : [];

  const {mutate,snapshot,runWorker,dataDir}=await import("./residents.mjs?"+randomUUID());
  const thread=mutate({action:"create",profile:{name:"Forge",instructions:"",memory:"",folder,provider:"codex",
    model:"mock-model",runner:"native",permissions:restricted,intervalMinutes:0,routine:"",...profile}});
  const state=()=>snapshot(thread);
  const task=()=>state().tasks[0];
  const latest=()=>state().turns.at(-1);
  const send=(prompt,extra={})=>mutate({action:"send",thread,taskId:task().id,requestId:randomUUID(),prompt,
    runner:"native",permissions:state().agents[0].permissions,expectedPersonal:state().personal,...extra});
  const edit=fields=>{
    const agent=state().agents[0];
    mutate({action:"edit",id:thread,profile:{...agent,...fields},expectedRoute:agent});
  };

  // Each run creates a new worker lease and a new stdio process.
  async function run(during, provider=runTurn) {
    const stop=new AbortController();
    const worker=runWorker(provider,{signal:stop.signal,tickMs:5,availableMemory:()=>2**32});
    const until=async condition=>{
      const deadline=Date.now()+10000;
      while (!condition()) {
        if (Date.now()>deadline) assert.fail("Timed out waiting for native task. "+latest()?.error);
        await sleep(10);
      }
    };
    try {
      await during?.(until);
      await until(()=>!state().capacity.running && !state().capacity.queued);
    } finally {
      stop.abort();
      await worker;
    }
    for (const text of [JSON.stringify(state()),readFileSync(join(dataDir,"state.sqlite"),"utf8")]) {
      assert.doesNotMatch(text,/PRIVATE_FIXTURE_DATA|FAKE_ACCESS_TOKEN|tester@example\.invalid/);
    }
  }
  // Test the stdio adapter independently with the fake executable as the only
  // available runtime. The provider integration tests above this layer use runTurn.
  const runAdapter=()=>run(undefined,input=>{
    const home=input.native.home;
    return runNative({...input,env:{HOME:home,CODEX_HOME:join(home,".codex"),PATH:root},
      flags:[],prompt:input.turn.prompt});
  });
  return {mutate,thread,folder,auth,mode,calls,send,edit,run,runAdapter,task,latest,state,root,dataDir};
}

test("personal defaults exclude unrelated skill and plugin files",async t=>{
  const {root,calls,send,run,latest}=await fixture(t,{permissions:{...restricted,config:"personal"}});
  for (const dir of ["codex-home/skills","codex-home/plugins",".agents/skills"]) {
    mkdirSync(join(root,dir,"fixture"),{recursive:true});
    writeFileSync(join(root,dir,"fixture","marker"),"private");
  }
  send("Review the task");
  await run();
  assert.equal(latest().status,"completed",latest().error);
  const [spawn]=calls("spawn");
  assert.deepEqual(spawn.personalMarkers,[]);
  for (const name of ["plugins","hooks","skill_mcp_dependency_install"]) {
    assert.ok(spawn.args.some((arg,i)=>arg===name && spawn.args[i-1]==="--disable"));
  }
});

test("native direct tasks resume after worker restart, report compaction and usage, and leave status local",async t=>{
  const {mode,calls,send,run,task,latest,state,mutate,thread,folder}=await fixture(t,{
    model:"",permissions:{...restricted,config:"personal"},
  });
  mode({mode:"compact"});
  const requestId=randomUUID();
  send("debug the tests",{requestId});
  send("debug the tests",{requestId});
  await run();
  assert.equal(latest().answer,"Simulated response",latest().error);
  assert.equal(latest().runner,"native");
  assert.equal(calls("initialize")[0].params.capabilities.experimentalApi,true);
  assert.match(latest().activity,/compact/i);
  assert.equal(latest().inputTokens,31);
  assert.equal(latest().outputTokens,8);
  assert.equal(task().native.state,"ready");
  assert.equal(calls("thread/start")[0].params.cwd,folder);
  assert.equal(calls("thread/start")[0].params.model,"mock-personal");
  assert.equal(calls("turn/start")[0].params.effort,"high");
  mode({});
  send("/status");
  assert.equal(latest().local,1);
  send("follow up");
  await run();
  assert.equal(latest().status,"completed",latest().error);
  assert.equal(calls("turn/start")[1].params.effort,"low");
  assert.equal(calls("thread/resume")[0].params.threadId,calls("turn/start")[0].params.threadId);
  const taskId=mutate({action:"newTask",thread,title:"Independent"});
  send("other task",{taskId});
  await run();
  assert.equal(latest().status,"completed",latest().error);
  assert.equal(calls("thread/start").length,2);
  assert.equal(calls("turn/start").length,3);
  assert.notEqual(calls("turn/start")[2].params.threadId,calls("turn/start")[0].params.threadId);
  assert.doesNotMatch(JSON.stringify(calls("turn/start")[2]),/debug the tests/);
  assert.equal(state().agents[0].runsToday,3);
  assert.ok(calls("spawn").every(call=>call.args.includes("app-server")));
});

test("native command, file, permission and MCP requests receive no authorization",async t=>{
  const {mode,send,run,calls}=await fixture(t);
  mode({mode:"approvals"});
  send("look around");
  await run();
  const replies=Object.fromEntries(calls(undefined).map(response=>[response.id,response.result]));
  assert.equal(replies.commandExecution.decision,"decline");
  assert.equal(replies.fileChange.decision,"decline");
  assert.deepEqual(replies.permissions.permissions,{});
  assert.equal(replies.mcp.action,"decline");
});

for (const modeName of ["missing","contextWindowExceeded","disconnect"]) {
  test("native "+modeName+" blocks replay until an explicit handoff from the saved task",async t=>{
    const {mode,send,run,calls,thread,task,latest,mutate,state}=await fixture(t);
    send("initial request");
    await run();
    assert.equal(latest().status,"completed",latest().error);
    mutate({...task(),action:"checkpoint",progress:"Done so far",decisions:"Pending review",
      nextActions:"Run next test",evidence:"Log excerpt"});
    mode({mode:modeName});
    send("uncertain request");
    await run();
    assert.equal(latest().status,"failed");
    assert.equal(task().native.state,"blocked");
    const count=modeName==="missing"?1:2;
    await run();
    assert.equal(calls("turn/start").length,count);
    assert.equal(calls("thread/start").length,1);
    const reset={action:"resetNative",thread,taskId:task().id,revision:task().native.revision};
    assert.throws(()=>mutate({...reset,revision:reset.revision+1}));
    mutate(reset);
    assert.equal(task().native,null);
    mode({});
    send("continue from the checkpoint");
    await run();
    assert.equal(task().native.state,"ready");
    assert.equal(calls("thread/start").length,2);
    assert.equal(calls("turn/start").length,count+1);
    const handoff=JSON.stringify(calls("turn/start").at(-1).params.input);
    for (const field of ["Done so far","Pending review","Run next test","Log excerpt"]) assert.ok(handoff.includes(field));
    assert.doesNotMatch(handoff,/uncertain request/);
    assert.equal(state().turns[0].answer,"Simulated response");
    assert.throws(()=>mutate(reset));
  });
}

test("stopping a native turn interrupts the child and discards late completion",async t=>{
  const {mode,calls,send,mutate,run,latest}=await fixture(t);
  mode({mode:"hold"});
  send("wait");
  await run(async until=>{
    await until(()=>latest().activity.includes("Inspecting workspace"));
    mutate({action:"stop",id:latest().id});
  });
  assert.equal(latest().status,"stopped");
  assert.equal(latest().answer,"");
  assert.equal(calls("turn/interrupt").length,1);
});

test("native grants, account binding and sandbox failures never launch a model or silently switch runner",async t=>{
  const {mode,calls,send,run,auth,edit,latest}=await fixture(t);
  assert.throws(()=>send("stale",{runner:"exec"}));
  send("stale grant");
  edit({permissions:{...restricted,config:"personal"}});
  assert.equal(latest().status,"stopped");
  send("stale account");
  auth("different");
  await run();
  assert.equal(latest().status,"failed");
  auth("workspace");
  mode({account:{type:"apiKey"}});
  send("wrong login");
  await run();
  assert.equal(latest().status,"failed");
  mode({mode:"insecure"});
  send("check sandbox");
  await run();
  assert.equal(latest().status,"failed");
  assert.equal(calls("turn/start").length,0);
  assert.ok(calls("spawn").every(call=>call.args.includes("app-server")));
});

test("account changes and toggling the runner cannot resurrect an old native thread",async t=>{
  const {send,run,calls,mode,task,edit,latest}=await fixture(t);
  send("create thread");
  await run();
  assert.equal(latest().status,"completed",latest().error);
  mode({account:{type:"chatgpt",email:"another@example.invalid",workspaceName:"Fixture",planType:"plus"}});
  send("do not disclose this");
  await run();
  assert.equal(latest().status,"failed");
  assert.equal(task().native.state,"blocked");
  edit({runner:"exec"});
  edit({runner:"native"});
  assert.throws(()=>send("still blocked"));
  assert.equal(calls("thread/resume").length,0);
  assert.equal(calls("turn/start").length,1);
});

test("quota rejection holds the provider across worker restarts without a second call",async t=>{
  const {send,run,calls,mode,state,latest}=await fixture(t);
  mode({mode:"usageLimitExceeded"});
  send("quota check");
  await run();
  assert.equal(latest().status,"failed");
  assert.ok(state().agents[0].providerLimitedUntil>Date.now());
  await run();
  assert.equal(calls("turn/start").length,1);
});

test("native sign-in distinguishes protocol, workspace and login failures before retry",async t=>{
  const {mode,run,send,calls,mutate,latest}=await fixture(t);
  for (const [failure,expected] of [
    [{mode:"unsupportedLogin"},/App Server compatibility/],
    [{mode:"accountUnavailable"},/could not verify the ChatGPT workspace/],
    [{mode:"wrongWorkspace"},/differs from the approved/],
    [{account:null},/active ChatGPT CLI login/],
  ]) {
    mode(failure);
    send("inspect");
    await run();
    assert.match(latest().error,expected);
    assert.equal(calls("thread/start").length,0);
    assert.equal(calls("turn/start").length,0);
  }
  mode({});
  mutate({action:"retry",id:latest().id,runner:"native",permissions:restricted});
  await run();
  assert.equal(latest().status,"completed",latest().error);
  assert.equal(calls("turn/start").length,1);
});

test("native checkpoint tool accepts one scoped update, redacts secrets and preserves other tasks",async t=>{
  const {mode,calls,send,run,mutate,thread,task,state,latest}=await fixture(t);
  const sibling=mutate({action:"newTask",thread,title:"Other"});
  const update={progress:"Reviewed",evidence:"FAKE_ACCESS_TOKEN",decisions:"Pending",nextActions:"Check diff"};
  mode({checkpoint:[
    {threadId:"wrong",arguments:update}, {turnId:"stale",arguments:update},
    {tool:"run_command",arguments:update}, {namespace:"mcp",arguments:update},
    {arguments:{progress:"forged",taskId:sibling}}, {arguments:{objective:"new goal"}},
    {arguments:{progress:" "}}, {arguments:{progress:"a".repeat(2001)}},
    {arguments:{decisions:[]}}, {arguments:update}, {arguments:{progress:"duplicate"}},
  ]});
  send("review");
  await run();
  const tools=calls("thread/start")[0].params.dynamicTools;
  assert.equal(tools.length,1);
  assert.equal(tools[0].name,"update_task_checkpoint");
  assert.equal(tools[0].inputSchema.additionalProperties,false);
  const replies=calls(undefined).filter(x=>x.result?.success);
  assert.deepEqual(replies.map(x=>x.id),["tool-9"]);
  assert.equal(latest().answer,"Simulated response",latest().error);
  assert.equal(task().objective,"review");
  assert.match(latest().activity,/Task checkpoint updated/);
  assert.equal(task().progress,"Reviewed");
  assert.equal(task().evidence,"[redacted]");
  assert.equal(task().decisions,"Pending");
  assert.equal(task().nextActions,"Check diff");
  assert.equal(state().tasks.find(row=>row.id===sibling).progress,"");
  mode({footer:{progress:"On resume"}});
  send("continue");
  await run();
  assert.equal(calls("thread/resume").length,1);
  assert.equal(latest().answer,"Simulated response");
  assert.equal(task().progress,"On resume");
  assert.equal(task().evidence,"[redacted]");
  mode({footer:{objective:"new goal",progress:"bad"}});
  send("another follow-up");
  await run();
  assert.equal(task().progress,"On resume");
  assert.equal(task().objective,"review");
});

test("native checkpoint never overwrites an operator edit made during a turn",async t=>{
  const {mode,send,run,latest,task,mutate,root}=await fixture(t);
  mode({mode:"checkpointRace",checkpoint:[{arguments:{progress:"model"}}]});
  send("review files");
  await run(async until=>{
    await until(()=>latest().activity.includes("Checkpoint staged"));
    mutate({...task(),action:"checkpoint",progress:"operator edit"});
    writeFileSync(join(root,"checkpoint-release"),"");
  });
  assert.equal(latest().status,"completed",latest().error);
  assert.equal(task().progress,"operator edit");
  assert.match(latest().activity,/Kept the newer edit/);
});

for (const modeName of ["checkpointFailed","checkpointHold"]) {
  test("discard staged checkpoint on "+modeName,async t=>{
    const {mode,send,run,latest,task,mutate}=await fixture(t);
    mode({mode:modeName,checkpoint:[{arguments:{progress:"unconfirmed"}}]});
    send("check");
    await run(async until=>{
      if (modeName==="checkpointHold") {
        await until(()=>latest().activity.includes("Inspecting workspace"));
        assert.match(latest().activity,/Checkpoint staged/);
        mutate({action:"stop",id:latest().id});
      }
    });
    if (modeName==="checkpointFailed") assert.match(latest().activity,/Checkpoint staged/);
    assert.equal(latest().status,modeName==="checkpointFailed" ? "failed" : "stopped");
    assert.equal(task().progress,"");
  });
}

test("native delivery reports both test boundaries and refuses compound shell exceptions",async t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),"deck-boundaries-")));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  symlinkSync(process.execPath,join(root,"node"));
  symlinkSync(new URL("./fixtures/fake-app-server.mjs",import.meta.url),join(root,"codex"));
  const tests=[],reviews=[];
  const allowed=["npm test","/bin/zsh -c 'npm test'","/bin/bash -lc 'npm test'"];
  const denied=["/bin/zsh -c 'npm test && git push'","/bin/zsh -c 'npm test'; git push",
    "/bin/zsh -c 'npm test' extra","/bin/zsh -c 'npm test\nrm file'","npm test > file",
    "/bin/zsh -c 'npm test $(id)'","/other/zsh -c 'npm test'"];
  for (const [mode,command] of [["unsafeCommand"],...[...allowed,...denied].flatMap(cmd=>[["command",cmd],["testEvidence",cmd]])]) {
    writeFileSync(join(root,"native-mode.json"),JSON.stringify({mode,command}));
    const activity=[];
    await runNative({
      agent:{folder:root,id:"a",permissions:{files:"write"}},turn:{thread:"a",source:"user"},
      signal:AbortSignal.timeout(5000),native:{credentials:()=>({accessToken:"fake",chatgptAccountId:"workspace"}),
        open:()=>null,selectModel:model=>assert.equal(model,"mock-default"),bind(){}},env:{HOME:root,CODEX_HOME:root,PATH:root},flags:[],prompt:"check",
      verifyLaunch(){},onUsage(){},onActivity:line=>activity.push(line),onTest:(...args)=>tests.push(args),
      requestCommand:({command})=>{reviews.push(command);return false;},
    });
    assert.equal(activity.includes("Tests passed (exit 0)"),mode==="testEvidence" && allowed.includes(command));
  }
  assert.deepEqual(tests,allowed.flatMap(cmd=>[["suite",false,false,cmd],["suite",true,true,cmd]]));
  assert.deepEqual(reviews,allowed);
});

function modelChoice(model, effort, isDefault=false) {
  return {model,isDefault,defaultReasoningEffort:effort,
    supportedReasoningEfforts:[{reasoningEffort:effort}]};
}

test("account model comparison uses metadata only, retains the task model and never switches after failure",async t=>{
  const {mode,calls,send,runAdapter,task,latest,mutate,thread}=await fixture(t,{model:""});
  const light=modelChoice("fixture-light","low",true);
  const deep=modelChoice("fixture-deep","high");
  mode({models:[light,{...deep,model:"hidden",hidden:true},deep]});
  send("Status?");
  assert.equal(latest().local,1);
  assert.equal(calls("spawn").length,0);
  send("Hi! Investigate a race condition.");
  await runAdapter();
  assert.equal(latest().status,"completed",latest().error);
  assert.equal(latest().resolvedModel,deep.model);
  assert.equal(task().native.model,deep.model);
  assert.equal(calls("thread/start")[0].params.model,deep.model);
  assert.equal(calls("turn/start")[0].params.effort,"high");
  send("/status");
  send("do it");
  await runAdapter();
  assert.equal(latest().status,"completed",latest().error);
  assert.equal(calls("thread/resume")[0].params.model,deep.model);
  assert.equal(calls("turn/start")[1].params.effort,"high");
  assert.equal(calls("model/list").length,2);
  assert.ok(calls("model/list").every(({params})=>!params.includeHidden && !params.input));
  mode({models:[light]});
  send("Hello!");
  assert.equal(latest().resolvedModel,deep.model);
  await runAdapter();
  assert.match(latest().error,/unavailable/);
  assert.equal(calls("turn/start").length,2);
  const taskId=mutate({action:"newTask",thread,title:"Another session"});
  send("Hello!",{taskId});
  await runAdapter();
  assert.equal(latest().resolvedModel,light.model);
  assert.equal(calls("turn/start")[2].params.effort,"low");
  assert.equal(calls("turn/start").length,3);
});

test("account model pins, personal defaults and overrides fail closed before any prompt",async t=>{
  const {mode,calls,send,runAdapter,latest,task,mutate}=await fixture(t,{
    model:"",permissions:{...restricted,config:"personal"},
  });
  const pinned=modelChoice("mock-personal","high");
  mode({models:[modelChoice("other","low",true),pinned]});
  send("hey");
  await runAdapter();
  assert.match(latest().error,/unavailable/);
  assert.equal(calls("thread/start").length,0);
  mutate({...task(),action:"reasoning",reasoning:"high"});
  send("hey");
  await runAdapter();
  assert.equal(latest().status,"completed",latest().error);
  assert.equal(calls("turn/start")[0].params.model,pinned.model);
  assert.equal(calls("turn/start")[0].params.effort,"high");
  mode({mode:"noCatalog"});
  send("review");
  await runAdapter();
  assert.match(latest().error,/model list/);
  assert.equal(calls("turn/start").length,1);
});

test("account model on retry is frozen across a checkpoint reset and catalog change",async t=>{
  const {mode,calls,send,runAdapter,latest,task,mutate,thread}=await fixture(t,{model:""});
  mode({mode:"disconnect",models:[modelChoice("original","low",true)]});
  send("Hi");
  await runAdapter();
  const failed=latest();
  assert.equal(failed.status,"failed");
  assert.equal(failed.resolvedModel,"original");
  mutate({action:"resetNative",thread,taskId:task().id,revision:task().native.revision});
  mode({models:[modelChoice("new-default","low",true),modelChoice("original","low")]});
  mutate({action:"retry",id:failed.id,runner:"native",permissions:restricted});
  await runAdapter();
  assert.equal(latest().status,"completed",latest().error);
  assert.deepEqual(calls("turn/start").map(c=>c.params.model),["original","original"]);
});

test("account model verification precedes one routed turn and preserves Folder only on resume",async t=>{
  const {root,folder,mode,calls}=await fixture(t);
  const {routePrompt,routingContext}=await import("./resident-routing.mjs");
  const agent={folder,id:"a",provider:"codex",permissions:{files:"write"}};
  const context=routingContext({revision:1,latestTurnId:null,nextActions:"Investigate a race condition"});
  const native={credentials:()=>({accessToken:"fake",chatgptAccountId:"workspace"}),
    open:()=> "existing",selectModel:model=>assert.equal(model,"mock-model"),
    bind:id=>assert.equal(id,"existing"),model:"mock-model"};
  const input={agent,native,env:{HOME:root,CODEX_HOME:root,PATH:root},flags:[],prompt:"do it",
    turn:{thread:"a",source:"user",effort:routePrompt(agent,"do it","auto",context).effort},
    verifyLaunch(){},onActivity(){},folderOnly:true,requestCommand:()=>assert.fail("Unexpected host review")};
  mode({mode:"wrongWorkspace"});
  await assert.rejects(runNative({...input,signal:AbortSignal.timeout(5000)}),/approved/);
  assert.equal(calls("model/list").length,0);
  mode({mode:"command"});
  await runNative({...input,signal:AbortSignal.timeout(5000)});
  assert.equal(calls("model/list").length,1);
  assert.equal(calls("turn/start").length,1);
  assert.equal(calls("turn/start")[0].params.effort,"high");
  for (const method of ["thread/resume","turn/start"]) {
    const {params}=calls(method)[0];
    assert.equal(params.model,"mock-model");
    assert.equal(params.permissions,"deck");
    assert.equal(params.approvalPolicy,"never");
    assert.equal(params.cwd,folder);
  }
  assert.equal(calls(undefined).find(call=>call.id==="cmd").result.decision,"decline");
});

test("account model comparison checks all pages, honors profile pins and rejects malformed listings",async t=>{
  const {mode,send,runAdapter,calls,latest}=await fixture(t);
  const fallback=modelChoice("other","low",true);
  const selected=modelChoice("mock-model","low");
  for (const models of [[fallback],[selected,selected],[{...selected,model:"FAKE_ACCESS_TOKEN"}]]) {
    mode({models});
    send("Hi");
    await runAdapter();
    assert.equal(latest().status,"failed");
    assert.equal(calls("turn/start").length,0);
  }
  mode({mode:"paged",models:[fallback,selected]});
  send("Hi");
  await runAdapter();
  assert.equal(latest().status,"completed",latest().error);
  assert.equal(calls("model/list").at(-1).params.cursor,"page-two");
  assert.equal(calls("turn/start").length,1);
  assert.equal(calls("turn/start")[0].params.model,selected.model);
  assert.match(latest().activity,/Pinned model.*2 eligible/);
});

test("native traces persist safe command, file, commentary and test events only on the matching turn",async t=>{
  const {send,mode,run,latest,state,calls}=await fixture(t);
  mode({mode:"trace"});
  send("Check this project");
  await run();
  const first=latest();
  assert.equal(first.status,"completed",first.error);
  assert.equal(first.answer,"Simulated response");
  assert.match(first.trace,/^\d\d:\d\d:\d\d UTC  \$ npm test/m);
  assert.match(first.trace,/Codex  Checking the routing rules\./);
  assert.match(first.trace,/Edited  lib\/example.ts/);
  assert.match(first.trace,/Shell command · exit 1/);
  assert.match(first.trace,/rg src · exit 0/);
  assert.match(first.trace,/npm test · exit 0 · pass 42 · fail 0/);
  assert.doesNotMatch(first.trace,/passwd|outside|\.env|private patch|shouldNeverAppear|Hidden reasoning|Stale update/);
  mode({});
  send("Another check");
  await run();
  assert.equal(state().turns[0].trace,first.trace);
  assert.equal(latest().trace,"");
  assert.doesNotMatch(JSON.stringify(calls("turn/start").at(-1).params.input),/Checking the routing rules|lib\/example/);
});

test("native traces are visible during work and survive stopping a turn",async t=>{
  const {send,mode,run,latest,mutate}=await fixture(t);
  mode({mode:"hold"});
  send("Inspect the checkout");
  await run(async until=>{
    await until(()=>latest().trace.includes("$ git status") || latest().status==="failed");
    assert.equal(latest().status,"running",latest().error);
    mutate({action:"stop",id:latest().id});
  });
  assert.equal(latest().status,"stopped");
  assert.match(latest().trace,/\$ git status/);
});

test("the local trace tail keeps whole lines and never becomes provider history",async t=>{
  const {send,run,latest}=await fixture(t);
  send("Check many files");
  await run(undefined,async({onTrace})=>{
    for (let i=0;i<120;i++) onTrace("Edited  src/"+i+"-"+"a".repeat(150));
    return "done";
  });
  const {trace}=latest();
  assert.ok(trace.length<=16384);
  assert.match(trace,/src\/119-/);
  assert.doesNotMatch(trace,/src\/0-/);
  for (const line of trace.split("\n")) assert.match(line,/^\d\d:\d\d:\d\d UTC  Edited  src\/\d+-a{150}$/);
  send("Report changes");
  await run(undefined,async({history,turn})=>{
    if ("trace" in turn || history.some(message=>"trace" in message)) throw Error("Unexpected trace in context");
    return "done";
  });
  assert.equal(latest().status,"completed",latest().error);
});

function skill(root,relative,name,body="Review the workspace.") {
  const dir=join(root,relative,name);
  mkdirSync(join(dir,"scripts"),{recursive:true});
  writeFileSync(join(dir,"SKILL.md"),"---\nname: "+name+"\ndescription: Inspect a change\n---\n"+body);
  return dir;
}

test("personal skill inventory scopes enabled plugin docs, helpers and mirrored paths to a private attempt",async t=>{
  const {root}=await fixture(t);
  const personal=".agents/skills";
  const ship=skill(root,personal,"ship");
  const helper=join(ship,"scripts","inspect.py");
  writeFileSync(helper,"print('fixture')");
  writeFileSync(join(ship,"scripts","credentials.txt"),"PRIVATE_FIXTURE_DATA");
  writeFileSync(join(ship,"auth.json"),"PRIVATE_FIXTURE_DATA");
  const privateFile=join(root,"private.txt");
  writeFileSync(privateFile,"PRIVATE_FIXTURE_DATA");
  symlinkSync(privateFile,join(ship,"scripts","linked.py"));
  linkSync(privateFile,join(ship,"scripts","linked-too.py"));
  symlinkSync(root,join(ship,"references"));
  skill(root,personal,"unsafe","token=DO_NOT_SHARE_ME_HERE");
  skill(root,personal+"/synced/id","other");
  skill(root,".claude/skills","story");
  skill(root,"codex-home/skills/.system","docs");
  const disabled=skill(root,"codex-home/skills","disabled");
  const plugins="codex-home/plugins/cache/market";
  const enabled=skill(root,plugins+"/engineering/1.0.0/skills","review");
  writeFileSync(join(enabled,"scripts","execute.py"),"PRIVATE_FIXTURE_DATA");
  skill(root,plugins+"/off/1.0.0/skills","ignored");
  skill(root,plugins+"/ambiguous/1.0.0/skills","ignored");
  skill(root,plugins+"/ambiguous/2.0.0/skills","ignored");
  writeFileSync(join(root,"codex-home","config.toml"),`
    [plugins."engineering@market"]
    enabled=true
    [plugins."off@market"]
    enabled=false
    [plugins."ambiguous@market"]
    enabled=true
    [[skills.config]]
    path=${JSON.stringify(join(disabled,"SKILL.md"))}
    enabled=false
  `);
  assert.deepEqual(personalSkillNames(),["docs","engineering:review","other","ship","story"]);
  const home=join(root,"private-home");
  mkdirSync(home);
  assert.throws(()=>prepareSkills(root,true,"/ship"),/private/);
  const mirror=prepareSkills(home,true,"/ship pr with $engineering:review and $story");
  assert.equal(mirror.count,5);
  assert.equal(mirror.inputs.length,3);
  assert.ok(mirror.inputs.every(s=>s.type==="skill" && s.path.startsWith(mirror.root+"/") && existsSync(s.path)));
  assert.match(readFileSync(join(mirror.root,"engineering--review","SKILL.md"),"utf8"),/name: engineering--review/);
  assert.equal(readFileSync(join(mirror.root,"ship","scripts","inspect.py"),"utf8"),"print('fixture')");
  for (const name of ["ship/scripts/linked.py","ship/scripts/linked-too.py","ship/scripts/credentials.txt",
    "ship/auth.json","ship/references","engineering--review/scripts/execute.py","unsafe/SKILL.md"]) {
    assert.ok(!existsSync(join(mirror.root,name)),name);
  }
  // A stale copy after interruption must disappear even on an isolated turn.
  assert.equal(prepareSkills(home,false,"$ship").count,0);
  assert.ok(!existsSync(mirror.root));
  assert.ok(existsSync(helper));
  symlinkSync(ship,mirror.root);
  assert.throws(()=>prepareSkills(home,true,"$ship"),/Unexpected/);
  assert.ok(existsSync(helper));
});

test("native personal commands use private skill inputs on start and resume without authorizing plugins",async t=>{
  const {root,send,run,calls,latest,mode}=await fixture(t,{permissions:{...restricted,config:"personal"}});
  skill(root,".agents/skills","ship");
  for (const prompt of ["/ship pr","use $ship verify"]) {
    send(prompt);
    await run();
    assert.equal(latest().status,"completed",latest().error);
    const {input}=calls("turn/start").at(-1).params;
    assert.equal(input[1]?.type,"skill");
    assert.equal(input[1].name,"ship");
    assert.ok(input[1].path.startsWith(join(root,"data","local","native")+"/"));
    assert.ok(!existsSync(input[1].path));
    assert.ok(calls("spawn").at(-1).args.includes("plugins"));
  }
  assert.equal(calls("thread/resume").length,1);
  mode({mode:"disconnect"});
  send("/ship");
  await run();
  assert.equal(latest().status,"failed");
  assert.ok(!existsSync(calls("turn/start").at(-1).params.input[1].path));
});

test("isolated native sessions never offer personal skills even for explicit mentions",async t=>{
  const {root,send,run,calls,latest}=await fixture(t);
  skill(root,".agents/skills","ship");
  send("use $ship");
  await run();
  assert.equal(latest().status,"completed",latest().error);
  assert.deepEqual(calls("turn/start")[0].params.input.map(i=>i.type),["text"]);
});

test("Folder only grants read access to disposable skill copies, never the host skill directories",async t=>{
  const {root,folder,calls}=await fixture(t);
  skill(root,".agents/skills","ship");
  const home=join(root,"private-home");
  mkdirSync(home);
  const agent={folder,id:"a",provider:"codex",permissions:{config:"personal",files:"write"}};
  const native={home,credentials:()=>({accessToken:"fake",chatgptAccountId:"workspace"}),
    open:()=>null,selectModel(){},bind(){}};
  const input={agent,native,env:{HOME:home,CODEX_HOME:home,PATH:root},flags:[],prompt:"$ship verify",
    turn:{thread:"a",source:"user",prompt:"$ship verify"},personalSkills:true,
    verifyLaunch(){},onActivity(){},folderOnly:true,requestCommand:()=>assert.fail("Unexpected host review")};
  await runNative({...input,signal:AbortSignal.timeout(5000)});
  const {args}=calls("spawn")[0];
  const permission=args.find(arg=>arg.startsWith("permissions.deck.filesystem="));
  assert.ok(permission.includes(JSON.stringify(join(home,".agents","skills"))+'="read"'));
  assert.ok(!permission.includes(join(root,".agents")));
  assert.ok(args.includes("permissions.deck.network.enabled=false"));
  assert.equal(calls("turn/start")[0].params.approvalPolicy,"never");
  assert.ok(!existsSync(join(home,".agents","skills")));
});

test("native profile and workspace confirmation is mandatory on start and resume", async t=>{
  const {mode,send,calls,runAdapter,task,latest,mutate,thread}=await fixture(t);
  const failures=["missingProfile","wrongProfile","inheritedProfile","partialProfile",
    "missingRoots","extraRoot","extraWritable","insecure"];
  for (const value of failures) {
    mode({mode:value});
    send("probe start");
    await runAdapter();
    assert.equal(latest().status,"failed",value);
    assert.match(latest().error,/isolation|sandbox or workspace/);
    assert.equal(calls("turn/start").length,0);
  }
  for (const [index,value] of failures.entries()) {
    mode({});
    send("establish an authorized session");
    await runAdapter();
    assert.equal(latest().status,"completed",latest().error);
    mode({mode:value});
    send("probe resume");
    await runAdapter();
    assert.match(latest().error,/isolation|sandbox or workspace/);
    assert.equal(calls("turn/start").length,index+1);
    assert.equal(task().native.state,"blocked");
    mutate({action:"resetNative",thread,taskId:task().id,revision:task().native.revision});
  }
});

test("legacy native bindings require checkpoint recovery without resuming or replaying",async t=>{
  const {send,runAdapter,latest,dataDir,calls,task,thread,mutate}=await fixture(t);
  send("first review");
  await runAdapter();
  assert.equal(latest().status,"completed",latest().error);
  const db=new DatabaseSync(join(dataDir,"state.sqlite"));
  try { db.prepare("UPDATE native_sessions SET binding=? WHERE taskId=?").run("a".repeat(64),task().id); }
  finally { db.close(); }
  send("follow-up");
  await runAdapter();
  assert.match(latest().error,/checkpoint/);
  assert.equal(task().native.state,"blocked");
  assert.equal(calls("thread/resume").length,0);
  assert.equal(calls("turn/start").length,1);
  mutate({action:"resetNative",thread,taskId:task().id,revision:task().native.revision});
  send("new task turn");
  await runAdapter();
  assert.equal(calls("thread/start").length,2);
  assert.equal(calls("turn/start").length,2);
});

async function personalFixture(t) {
  const scope={...restricted,files:"write",config:"personal"};
  const f=await fixture(t,{permissions:scope});
  const config=join(f.root,"codex-home/config.toml");
  const settings=`default_permissions="personal"
approval_policy="on-request"
[features]
network_proxy=true
[permissions.personal.filesystem]
":minimal"="read"
":workspace_roots"="write"
":tmpdir"="write"
"${f.root}/extra"="write"
[permissions.personal.network]
enabled=true
allow_local_binding=true
[permissions.personal.network.domains]
"localhost"="allow"
`;
  writeFileSync(config,settings);
  const {mac}=f.state().personal;
  assert.match(mac,/^[a-f0-9]{64}$/);
  const approval={taskId:f.task().id,cwd:f.folder,prompt:"inspect",mac};
  const ask=(extra={})=>f.send("inspect",{permissions:{...scope,mac},writeApproval:approval,...extra});
  return {...f,config,settings,approval,ask};
}

test("personal Mac access is reviewed per direct message, pinned on resume and never a project grant",async t=>{
  const f=await personalFixture(t);
  assert.throws(()=>f.ask({writeApproval:undefined}),/Review Mac/);
  assert.throws(()=>f.ask({writeApproval:{...f.approval,remember:true}}),/Review Mac/);
  f.ask();
  await f.run();
  assert.equal(f.latest().status,"completed",f.latest().error);
  assert.equal(f.state().writeGrant,null);
  f.ask();
  await f.run();
  assert.equal(f.latest().status,"completed",f.latest().error);
  for (const method of ["thread/start","thread/resume","turn/start"]) {
    const {params}=f.calls(method)[0];
    assert.equal(params.permissions,"personal");
    assert.equal(params.approvalPolicy,"on-request");
    assert.equal(params.approvalsReviewer,"auto_review");
  }
  assert.equal(f.calls("turn/start").length,2);
  assert.ok(f.calls("spawn")[0].args.includes("features.network_proxy=true"));
});

test("personal Mac access fails closed on policy drift and unexpected sandbox roots",async t=>{
  const f=await personalFixture(t);
  f.ask();
  writeFileSync(f.config,f.settings.replace("localhost","example.invalid"));
  await f.run();
  assert.equal(f.latest().status,"failed");
  assert.equal(f.calls("spawn").length,0);
  writeFileSync(f.config,f.settings);
  f.mode({mode:"extraWritable"});
  f.ask();
  await f.run();
  assert.match(f.latest().error,/sandbox or workspace mismatch/);
  assert.equal(f.calls("turn/start").length,0);
});

test("desktop tools and direct edits require explicit review and stay bound to one task",async t=>{
  const f=await personalFixture(t);
  mkdirSync(join(f.folder,".git"));
  const draft=join(f.folder,"uncommitted.txt");
  writeFileSync(draft,"keep me");
  const extras={desktop:f.state().personal.desktop,direct:true};
  const permissions={...restricted,files:"write",config:"personal",mac:f.approval.mac,...extras};
  const writeApproval={...f.approval,...extras};
  assert.throws(()=>f.ask({permissions}),/Review desktop/);
  f.mode({mode:"desktop"});
  f.ask({permissions,writeApproval});
  assert.throws(()=>f.ask({permissions,writeApproval}),/Wait|pending|queued/);
  await f.run(async until=>{
    await until(()=>f.state().approvals.length);
    const [request]=f.state().approvals;
    assert.equal(request.tool,true);
    const decision={action:"decideCommand",id:request.id,thread:f.thread,taskId:f.task().id,
      controlRevision:f.task().control.revision,project:f.folder,allow:true};
    f.mutate(decision);
    assert.throws(()=>f.mutate(decision),/expired/);
  });
  assert.equal(f.latest().status,"completed",f.latest().error);
  assert.equal(f.calls("account/login/start").length,0);
  assert.equal(f.calls("turn/start")[0].params.cwd,f.folder);
  assert.equal(readFileSync(draft,"utf8"),"keep me");
  assert.ok(f.calls("spawn")[0].args.includes("computer_use"));
  assert.equal(f.calls(undefined).find(x=>x.id==="desktop")?.result.action,"accept");
  assert.equal(f.task().native.direct,true);
  assert.equal(f.task().native.desktop,true);
  assert.equal(f.task().worktree,null);
  assert.throws(()=>f.ask(),/new task/);
  f.mode({});
  f.ask({permissions,writeApproval});
  await f.run();
  assert.equal(f.latest().status,"completed",f.latest().error);
  assert.equal(f.calls("thread/resume").length,1);
});

test("desktop configuration changes block launch",async t=>{
  const f=await personalFixture(t);
  const desktop=f.state().personal.desktop;
  f.ask({permissions:{...restricted,files:"write",config:"personal",mac:f.approval.mac,desktop},
    writeApproval:{...f.approval,desktop}});
  writeFileSync(f.config,f.settings+'\n[plugins.fixture]\nenabled=true\n');
  await f.run();
  assert.equal(f.calls("turn/start").length,0);
  assert.equal(f.latest().status,"failed");
});

test("first answer timing ignores commentary, whitespace and unrelated deltas",async t=>{
  const {root,mode,send,run,latest}=await fixture(t);
  mode({mode:"answerTiming"});
  send("Measure the response");
  let first;
  await run(async until=>{
    await until(()=>latest().activity.includes("Inspecting workspace"));
    assert.equal(latest().firstAnswerMs,null);
    writeFileSync(join(root,"release-delta"),"");
    await until(()=>latest().firstAnswerMs!=null);
    first=latest().firstAnswerMs;
    assert.ok(first>=latest().firstActivityMs);
    assert.equal(latest().status,"running");
    writeFileSync(join(root,"release-completion"),"");
  });
  assert.equal(latest().firstAnswerMs,first);
  assert.ok(latest().totalMs>=latest().answerReadyMs && latest().answerReadyMs>=first);
  assert.equal(latest().answer,"Simulated response");
  mode({});
  send("No streamed text");
  await run();
  assert.equal(latest().firstAnswerMs,null);
  assert.ok(latest().answerReadyMs!=null && latest().totalMs>=latest().answerReadyMs);
});
