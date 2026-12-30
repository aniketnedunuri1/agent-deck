import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { restricted } from "./resident-permissions.mjs";
import { codexHelp } from "./fixtures/codex-help.mjs";
import { runTurn } from "./resident-provider.mjs";

function repo(folder, label) {
  mkdirSync(folder);
  const git=(...args)=>execFileSync("git",args,{cwd:folder,stdio:"pipe"});
  git("init","-q");
  writeFileSync(join(folder,"README"),label+"\n");
  mkdirSync(join(folder,".codex"));
  writeFileSync(join(folder,".codex/config.toml"),'[mcp_servers.fixture]\nurl="http://127.0.0.1:1/mcp"\n');
  git("add","README",".codex/config.toml");
  git("-c","user.name=Fixture","-c","user.email=test@example.invalid","commit","-qm","initial");
  writeFileSync(join(folder,"README"),"uncommitted "+label+"\n");
}

async function fixture(t,{write=false,dailyLimit=null,readRepo=false}={}) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),"deck-projects-")));
  const before=process.env;
  t.after(()=>{process.env=before;rmSync(root,{recursive:true,force:true});});
  const a=join(root,"project A"), b=join(root,"project B");
  symlinkSync(process.execPath,join(root,"node"));
  symlinkSync(new URL("./fixtures/fake-app-server.mjs",import.meta.url),join(root,"codex"));
  symlinkSync(execFileSync("which",["git"],{encoding:"utf8"}).trim(),join(root,"git"));
  process.env={HOME:root,CODEX_HOME:root,PATH:root,DECK_RESIDENTS_DIR:join(root,"data")};
  writeFileSync(join(root,"auth.json"),JSON.stringify({
    auth_mode:"chatgpt",tokens:{access_token:"fake",account_id:"workspace"},
  }));
  if (write || readRepo) { repo(a,"A"); repo(b,"B"); }
  else { mkdirSync(a); mkdirSync(b); }
  const mode=value=>writeFileSync(join(root,"native-mode.json"),JSON.stringify({mode:value}));
  const log=join(root,"native-calls.jsonl");
  const calls=method=>existsSync(log)?readFileSync(log,"utf8").trim().split("\n")
    .map(line=>JSON.parse(line)).filter(call=>call.method===method).map(call=>call.params ?? call):[];
  const {mutate,snapshot,runWorker,currentLocation,checkPull,dataDir}=await import("./residents.mjs?"+randomUUID());
  const permissions=write?{...restricted,files:"write"}:restricted;
  const thread=mutate({action:"create",profile:{
    name:"Forge",instructions:"shared role",memory:"primary private notes",folder:a,runner:"native",permissions,
    model:"mock-model",provider:"codex",dailyLimit,intervalMinutes:0,routine:"",
  }});
  const state=project=>snapshot(thread,project);
  const task=project=>state(project).tasks[0];
  const last=project=>state(project).turns.at(-1);
  const send=(project,prompt,extra={})=>{
    const taskId=extra.taskId ?? task(project).id;
    return mutate({action:"send",thread,project,taskId,prompt,requestId:randomUUID(),permissions,runner:"native",
      ...(write && {writeApproval:{taskId,cwd:project,prompt}}),...extra});
  };
  const add=folder=>mutate({action:"addProject",thread,folder});
  const revoke=folder=>mutate({action:"revokeProject",thread,folder});
  const reset=project=>mutate({action:"resetNative",thread,project,taskId:task(project).id,revision:task(project).native.revision});
  const run=async (during,provider=runTurn)=>{
    const stop=new AbortController();
    const worker=runWorker(provider,{signal:stop.signal,tickMs:10,availableMemory:()=>2**32});
    const until=async condition=>{
      const deadline=Date.now()+18000;
      while (!condition()) {
        if (Date.now()>deadline) assert.fail("Workers did not settle. "+JSON.stringify([state(a).turns,state(b).turns]));
        await sleep(20);
      }
    };
    try {
      if (during) await during(until);
      else await until(()=>!state().capacity.running && !state().capacity.queued);
    } finally {
      stop.abort();
      await worker;
    }
  };
  // Existing installations can still have grants created before the folder default.
  function legacyGrant(project) {
    const id=state(project).writeGrant;
    const db=new DatabaseSync(join(dataDir,"state.sqlite"));
    try { assert.equal(db.prepare("DELETE FROM folder_limits WHERE grantId=?").run(id).changes,1); }
    finally { db.close(); }
  }
  return {legacyGrant,a,b,dataDir,thread,currentLocation,checkPull,mutate,mode,calls,state,task,last,send,add,revoke,reset,run,snapshot};
}

test("one Forge edits two repositories concurrently, retains stopped edits and resumes the right thread after restart",async t=>{
  const {a,b,thread,mutate,send,run,task,last,add,calls,mode,reset,state}=await fixture(t,{write:true});
  assert.deepEqual(state().agents[0].projects,[a]);
  add(b);
  assert.deepEqual(state(b).agents[0].projects,[a,b]);
  assert.equal(state(b).project,b);
  assert.notEqual(task(a).id,task(b).id);
  const prompt="[fixture:write beta]";
  assert.throws(()=>send(b,prompt,{writeApproval:{taskId:task(b).id,cwd:a,prompt}}));
  send(a,"[fixture:write alpha] [fixture:hold]");
  send(b,prompt);
  await run(async until=>{
    await until(()=>last(a).activity.includes("Inspecting workspace") && last(b).status==="completed");
    assert.equal(last(a).status,"running");
    mutate({action:"stop",id:last(a).id});
    await until(()=>last(a).status==="stopped");
  });

  const alpha=task(a).worktree, beta=task(b).worktree;
  assert.notEqual(alpha.path,beta.path);
  assert.equal(alpha.state,"stopped");
  assert.match(alpha.diff,/\+alpha/);
  assert.match(beta.diff,/\+beta/);
  assert.doesNotMatch(alpha.diff,/beta/);
  assert.doesNotMatch(beta.diff,/alpha/);
  for (const [folder,label,tree] of [[a,"A",alpha],[b,"B",beta]]) {
    assert.equal(readFileSync(join(folder,"README"),"utf8"),"uncommitted "+label+"\n");
    assert.equal(readFileSync(join(tree.path,"README"),"utf8"),label+"\n");
    assert.ok(!existsSync(join(folder,"native-edit.txt")));
    assert.ok(existsSync(join(folder,".codex/config.toml")));
    assert.ok(!existsSync(join(tree.path,".codex/config.toml")));
  }
  const turnA=calls("turn/start").find(c=>c.cwd===alpha.path);
  const turnB=calls("turn/start").find(c=>c.cwd===beta.path);
  assert.notEqual(turnA.threadId,turnB.threadId);
  assert.match(JSON.stringify(turnA.input),/primary private notes/);
  assert.match(JSON.stringify(turnB.input),/shared role/);
  assert.doesNotMatch(JSON.stringify(turnB.input),/primary private notes|alpha/);

  mutate({action:"remember",thread,project:b,sourceTurnId:last(b).id,text:"beta fact"});
  mutate({...task(b),action:"checkpoint",thread,project:b,progress:"beta progress",evidence:"beta evidence",
    decisions:"beta decision",nextActions:"beta action"});
  assert.deepEqual(state(a).facts,[]);
  send(b,"continue beta");
  await run();
  assert.equal(last(b).status,"completed",last(b).error);
  const resumed=calls("turn/start").at(-1);
  assert.equal(resumed.threadId,turnB.threadId);
  assert.equal(resumed.cwd,beta.path);
  assert.match(JSON.stringify(resumed.input),/beta fact/);

  mode("contextWindowExceeded");
  send(b,"exhausted request");
  await run();
  assert.equal(task(b).native.state,"blocked");
  reset(b);
  mode(null);
  send(b,"fresh request");
  reset(a);
  send(a,"inspect alpha");
  await run();
  const starts=calls("turn/start");
  assert.equal(starts.length,6);
  const handoff=starts.findLast(c=>c.cwd===beta.path);
  assert.notEqual(handoff.threadId,turnB.threadId);
  for (const field of ["progress","evidence","decision","action","fact"]) {
    assert.ok(JSON.stringify(handoff.input).includes("beta "+field));
  }
  assert.doesNotMatch(JSON.stringify(handoff.input),/exhausted request|primary private notes|alpha/);
  assert.doesNotMatch(JSON.stringify(starts.findLast(c=>c.cwd===alpha.path).input),/beta/);
  assert.equal(task(a).worktree.diff,alpha.diff);
  assert.equal(task(b).worktree.diff,beta.diff);
});

test("revoking an extra project stops only its running and queued jobs and blocks old thread reuse",async t=>{
  const {a,b,add,revoke,send,run,state,task,last,mutate,calls}=await fixture(t);
  assert.throws(()=>revoke(a));
  assert.throws(()=>send(b,"unapproved"));
  add(b);
  const general=task(b).id;
  send(a,"primary [fixture:hold]");
  send(b,"secondary [fixture:hold]");
  send(b,"queued secondary");
  await run(async until=>{
    await until(()=>state().capacity.running===2 && last(a).activity.includes("Inspecting workspace") &&
      state(b).turns[0].activity.includes("Inspecting workspace"));
    assert.equal(last(b).status,"queued");
    revoke(b);
    await until(()=>state().capacity.running===1 && !state().capacity.queued);
    assert.equal(last(a).status,"running");
    assert.equal(state(b).project,a);
    assert.deepEqual(state(b).turns,state(a).turns);
    assert.throws(()=>send(b,"stale tab",{taskId:general}));
    mutate({action:"stop",id:last(a).id});
    await until(()=>last(a).status==="stopped");
  });
  add(b);
  assert.equal(task(b).id,general);
  assert.equal(task(b).native.state,"blocked");
  assert.deepEqual(state(b).turns.map(t=>t.status),["stopped","stopped"]);
  assert.throws(()=>send(b,"no silent reuse"));
  assert.equal(calls("turn/start").length,2);
});

test("project selection binds tasks, facts, status and retries to the approved repository",async t=>{
  const {a,b,thread,add,send,run,task,last,state,mutate,calls}=await fixture(t);
  add(b);
  const general=task(b);
  assert.throws(()=>send(b,"foreign task",{taskId:task(a).id}));
  assert.throws(()=>mutate({action:"newTask",thread,project:b,title:"wrong",generalId:task(a).id}));
  const taskId=mutate({action:"newTask",thread,project:b,title:"local",generalId:general.id});
  send(b,"secondary question",{taskId});
  await run();
  const sourceTurnId=last(b).id;
  assert.throws(()=>mutate({action:"remember",thread,project:a,sourceTurnId,text:"cross-project"}));
  const id=mutate({action:"remember",thread,project:b,sourceTurnId,text:"correct"});
  assert.throws(()=>mutate({action:"forget",thread,project:a,id,revision:0}));
  mutate({action:"editFact",thread,project:b,id,revision:0,text:"corrected"});
  assert.equal(state(b).facts[0].text,"corrected");
  mutate({action:"forget",thread,project:b,id,revision:1});
  send(b,"/status",{taskId});
  assert.match(last(b).answer,/secondary question/);
  assert.equal(calls("turn/start").length,1);
  send(b,"retry this");
  mutate({action:"stop",id:last(b).id});
  const retry={action:"retry",id:last(b).id,runner:"native",permissions:restricted};
  assert.throws(()=>mutate({...retry,project:a}));
  mutate({...retry,project:b});
  await run();
  assert.equal(last(b).status,"completed",last(b).error);
  assert.equal(calls("turn/start").at(-1).cwd,b);
  assert.deepEqual(state(a).turns,[]);
});

test("parallel projects share the host ceiling and one daily budget",async t=>{
  const {a,b,add,send,run,state,last,mutate,calls}=await fixture(t,{dailyLimit:2});
  add(b);
  mutate({action:"settings",settings:{...state().settings,maxConcurrent:1}});
  send(a,"primary [fixture:hold]");
  send(b,"secondary");
  send(a,"over budget");
  await run(async until=>{
    await until(()=>state(a).turns[0].activity.includes("Inspecting workspace"));
    assert.equal(last(b).status,"queued");
    assert.equal(state().capacity.running,1);
    mutate({action:"stop",id:state(a).turns[0].id});
    await until(()=>last(b).status==="completed");
    assert.equal(state().agents[0].runsToday,2);
    assert.equal(last(a).status,"queued");
  });
  assert.equal(calls("turn/start").length,2);
});

test("project grants canonicalize aliases and a replaced folder cannot redirect a queued turn",async t=>{
  const {a,b,add,revoke,state,send,run,last,calls}=await fixture(t);
  const alias=b+" alias";
  symlinkSync(b,alias);
  for (const folder of [a,"relative",b+" missing",process.env.DECK_RESIDENTS_DIR,process.env.HOME]) {
    assert.throws(()=>add(folder));
  }
  add(alias);
  add(b);
  assert.deepEqual(state(alias).agents[0].projects,[a,b]);
  assert.equal(state(alias).project,b);
  send(b,"inspect secondary");
  rmSync(b,{recursive:true});
  symlinkSync(a,b);
  await run();
  assert.equal(last(b).status,"failed");
  assert.deepEqual(calls("turn/start"),[]);
  revoke(b);
  assert.deepEqual(state().agents[0].projects,[a]);
});

test("a queued follow-up waits for its native task while another task in that project can finish",async t=>{
  const {a,thread,send,run,state,task,last,mutate,calls}=await fixture(t);
  const taskId=mutate({action:"newTask",thread,project:a,title:"independent",generalId:task(a).id});
  send(a,"first [fixture:hold]");
  send(a,"ordered follow-up");
  send(a,"independent",{taskId});
  await run(async until=>{
    await until(()=>state(a).turns[0].activity.includes("Inspecting workspace") && last(a).status==="completed");
    assert.deepEqual(state(a).turns.map(turn=>turn.status),["running","queued","completed"]);
    assert.equal(calls("turn/start").length,2);
    for (const turn of state(a).turns.slice(0,2)) mutate({action:"stop",id:turn.id});
    await until(()=>!state().capacity.running);
  });
});

test("a stale approval cannot grant access under changed settings",async t=>{
  const {a,b,thread,mutate,state}=await fixture(t);
  const current=state().agents[0];
  const approve=changes=>mutate({action:"addProject",thread,folder:b,expectedRoute:{...current,...changes}});
  assert.throws(()=>approve({folder:b}),/settings changed/);
  assert.throws(()=>approve({runner:"exec"}),/settings changed/);
  assert.throws(()=>approve({permissions:{...restricted,files:"write"}}),/Permissions changed/);
  assert.deepEqual(state().agents[0].projects,[a]);
  approve({});
  assert.deepEqual(state().agents[0].projects,[a,b]);
});

test("a resumed engineering task syncs, selects Node and prepares local npm dependencies before dispatch",async t=>{
  const {a,send,run,last,task,calls}=await fixture(t,{write:true});
  send(a,"first review");
  await run();
  const original=task(a).worktree;
  const git=(...args)=>execFileSync("git",args,{cwd:a,encoding:"utf8"}).trim();
  const root={name:"test",dependencies:{demo:"1.0.0"}};
  const packages={"node_modules/demo":{version:"1.0.0",resolved:"https://registry.npmjs.org/demo/-/demo-1.0.0.tgz",
    integrity:"sha512-"+"A".repeat(86)+"=="}};
  writeFileSync(join(a,"package.json"),JSON.stringify(root));
  writeFileSync(join(a,"package-lock.json"),JSON.stringify({lockfileVersion:3,packages:{"":root,...packages}}));
  writeFileSync(join(a,".nvmrc"),"24\n");
  writeFileSync(join(a,".gitignore"),"/node_modules\n");
  mkdirSync(join(a,"node_modules/demo"),{recursive:true});
  writeFileSync(join(a,"node_modules/.package-lock.json"),JSON.stringify({lockfileVersion:3,packages}));
  writeFileSync(join(a,"node_modules/demo/package.json"),JSON.stringify({name:"demo",version:"1.0.0"}));
  git("add","package.json","package-lock.json",".nvmrc",".gitignore");
  git("-c","user.name=Fixture","-c","user.email=test@example.invalid","commit","-qm","runtime pin");
  send(a,"continue review");
  await run();
  assert.equal(last(a).status,"completed",last(a).error);
  const {base,path,checks}=task(a).worktree;
  assert.equal(path,original.path);
  assert.notEqual(base,original.base);
  assert.equal(base,git("rev-parse","HEAD"));
  assert.match(checks,/Synced clean task/);
  assert.match(checks,/Node 24\./);
  assert.ok(existsSync(join(path,"node_modules/demo/package.json")));
  assert.equal(calls("thread/resume").length,1);
  const flags=calls("spawn").at(-1).args;
  assert.ok(flags.includes("allow_login_shell=false"));
  assert.ok(flags.some(arg=>arg.startsWith("shell_environment_policy.set.PATH=")));
  assert.match(JSON.stringify(calls("turn/start").at(-1).input),/Synced clean task/);
  assert.equal(readFileSync(join(a,"README"),"utf8"),"uncommitted A\n");
  writeFileSync(join(path,".nvmrc"),"999");
  send(a,"unavailable runtime");
  await run();
  assert.match(last(a).error,/No matching Node/);
  assert.equal(calls("turn/start").length,2);
  assert.equal(task(a).native.state,"ready");
});

test("native resume isolates only Codex's trust marker for the verified Git root",async t=>{
  const {a,b,send,run,task,last,calls,add}=await fixture(t,{write:true});
  const linked=join(process.env.HOME,"approved linked project");
  execFileSync("git",["worktree","add","--detach",linked,"HEAD"],{cwd:a,stdio:"pipe"});
  // Start from a linked source, as when the operator uses a PR worktree.
  const project=linked;
  add(project);
  const native=join(process.env.DECK_RESIDENTS_DIR,"local","native");
  const marker=dir=>'[projects."'+dir+'"]\ntrust_level = "trusted"\n';
  send(project,"first");
  await run();
  assert.equal(last(project).status,"completed",last(project).error);
  const home=join(native,readdirSync(native)[0]);
  const config=join(home,".codex","config.toml");
  const thread=calls("thread/start").length;
  for (const value of [marker(b),marker(a)+'model = "private_setting"\n',marker(a)+marker(b),'broken = "private_setting']) {
    writeFileSync(config,value);
    send(project,"verify");
    await run();
    assert.match(last(project).error,/Unexpected config.toml/);
    assert.doesNotMatch(last(project).error,/private_setting/);
    assert.equal(readFileSync(config,"utf8"),value);
    assert.equal(task(project).native.state,"ready");
  }
  rmSync(config);
  symlinkSync(join(a,".codex/config.toml"),config);
  send(project,"link");
  await run();
  assert.match(last(project).error,/Unexpected config.toml/);
  rmSync(config);
  assert.equal(calls("turn/start").length,1);
  for (let i=0;i<2;i++) {
    writeFileSync(config,marker(a),{mode:0o600});
    send(project,"continue");
    await run();
    assert.equal(last(project).status,"completed",last(project).error);
    assert.equal(existsSync(config),false);
    assert.equal(calls("thread/resume").at(-1).threadId,calls("turn/start")[0].threadId);
  }
  assert.equal(calls("thread/start").length,thread);
  assert.equal(calls("turn/start").length,3);
  assert.equal(readdirSync(home).filter(name=>name.startsWith("project-trust-")).length,1);
  assert.match(readFileSync(join(a,".codex/config.toml"),"utf8"),/mcp_servers/);
});

test("native worktree trust is explicit, scoped to agent and repository, and revocable across tasks and retries",async t=>{
  const {a,b,thread,mutate,state,task,last,send,add,revoke,calls}=await fixture(t,{write:true});
  add(b);
  const taskId=task(b).id, prompt="check this project";
  const once={taskId,cwd:b,prompt};
  send(b,prompt);
  assert.equal(state(b).writeGrant,null);
  assert.throws(()=>send(b,"not yet trusted",{writeApproval:undefined}));
  mutate({action:"stop",id:last(b).id});
  const retry={action:"retry",id:last(b).id,runner:"native",project:b,permissions:last(b).permissions};
  mutate({...retry,writeApproval:{...once,remember:true}});
  const writeGrant=state(b).writeGrant;
  assert.ok(writeGrant && typeof writeGrant==="string");
  assert.equal(state(b).folderOnly,true);
  const trusted={writeGrant,writeApproval:undefined};
  assert.equal(state(a).writeGrant,null);
  assert.throws(()=>send(a,"wrong project",trusted));
  const other=mutate({action:"create",profile:{...state(a).agents[0],name:"Other",folder:b}});
  const otherState=(await import("./residents.mjs?"+randomUUID())).snapshot;
  assert.equal(otherState(other,b).writeGrant,null);
  assert.equal(otherState(thread,b).writeGrant,writeGrant);
  assert.throws(()=>send(b,"wrong agent",{...trusted,thread:other,taskId:otherState(other,b).tasks[0].id}));
  const sibling=mutate({action:"newTask",thread,project:b,title:"also trusted",generalId:taskId});
  send(b,"second task",{...trusted,taskId:sibling});
  send(b,"continue",trusted);
  const remove={action:"revokeWrite",thread,project:b,writeGrant};
  mutate(remove);
  assert.equal(state(b).writeGrant,null);
  assert.ok(state(b).turns.every(turn=>turn.status==="stopped"));
  assert.throws(()=>send(b,"stale tab",trusted));
  assert.throws(()=>mutate({...retry,writeGrant}));
  send(b,prompt,{writeApproval:{...once,remember:true}});
  const next=state(b).writeGrant;
  assert.ok(next && next!==writeGrant);
  assert.throws(()=>mutate(remove));
  mutate({...retry,writeGrant:next});
  revoke(b);
  add(b);
  assert.equal(state(b).writeGrant,null);
  assert.throws(()=>send(b,"stale after re-adding",{...trusted,writeGrant:next}));
  assert.equal(calls("turn/start").length,0);
});

test("a trusted task still requires one decision per native command and revocation cancels pending approval",async t=>{
  const {legacyGrant,a,b,thread,mutate,state,task,last,send,add,calls,mode,run}=await fixture(t,{write:true});
  add(b);
  mode("command");
  const taskId=task(a).id, prompt="run checks";
  send(a,prompt,{writeApproval:{taskId,cwd:a,prompt,remember:true}});
  legacyGrant(a);
  const writeGrant=state(a).writeGrant;
  const decisions=()=>calls(undefined).filter(message=>message.id==="cmd").map(message=>message.result.decision);
  const seen=new Set();
  for (const allow of [true,false,null]) {
    if (seen.size) send(a,"continue checks",{writeApproval:undefined,writeGrant});
    await run(async until=>{
      await until(()=>state(a).approvals.length || last(a).status==="failed");
      const [pending]=state(a).approvals;
      assert.ok(pending,last(a).error);
      assert.equal(pending.command,"npm test");
      assert.equal(pending.cwd,task(a).worktree.path);
      assert.equal(pending.taskId,taskId);
      assert.ok(pending.expires>Date.now());
      assert.ok(!seen.has(pending.id));
      seen.add(pending.id);
      assert.deepEqual(state(b).approvals,[]);
      const decision={action:"decideCommand",thread,project:a,taskId,id:pending.id,controlRevision:0,allow:true};
      assert.throws(()=>mutate({...decision,controlRevision:1}));
      assert.throws(()=>mutate({...decision,taskId:task(b).id,project:b}));
      assert.throws(()=>mutate({...decision,allow:"true"}));
      if (allow===null) mutate({action:"revokeWrite",thread,project:a,writeGrant});
      else mutate({...decision,allow});
      assert.throws(()=>mutate(decision));
      await until(()=>!state().capacity.running);
      assert.deepEqual(state(a).approvals,[]);
      assert.equal(last(a).status,allow===null ? "stopped":"completed",last(a).error);
    });
    if (allow===true) assert.deepEqual(decisions(),["accept"]);
    if (allow===false) assert.deepEqual(decisions(),["accept","decline"]);
  }
  assert.equal(decisions().filter(value=>value==="accept").length,1);
  assert.equal(calls("thread/resume").length,2);
  assert.equal(state(a).writeGrant,null);
});

test("native workspace writes fail closed before a model turn when command review is delegated",async t=>{
  const {legacyGrant,a,task,send,mode,run,calls,last,state}=await fixture(t,{write:true});
  mode("wrongReviewer");
  const prompt="run tests";
  send(a,prompt,{writeApproval:{taskId:task(a).id,cwd:a,prompt,remember:true}});
  legacyGrant(a);
  await run();
  assert.equal(last(a).status,"failed");
  assert.equal(calls("thread/start")[0].approvalsReviewer,"user");
  assert.equal(calls("turn/start").length,0);
  assert.deepEqual(state(a).approvals,[]);
});

test("a trusted checkout cannot be redirected to another account or another repository at the same path",async t=>{
  const {a,send,task,state,run,calls,last}=await fixture(t,{write:true});
  const prompt="check the checkout";
  send(a,prompt,{writeApproval:{taskId:task(a).id,cwd:a,prompt,remember:true}});
  const writeGrant=state(a).writeGrant;
  assert.ok(writeGrant);
  const auth=join(process.env.CODEX_HOME,"auth.json");
  const original=readFileSync(auth,"utf8");
  writeFileSync(auth,original.replace('"workspace"','"different"'));
  assert.equal(state(a).writeGrant,null);
  assert.throws(()=>send(a,"different account",{writeGrant,writeApproval:undefined}));
  writeFileSync(auth,original);
  assert.equal(state(a).writeGrant,writeGrant);
  rmSync(a,{recursive:true});
  repo(a,"replacement");
  assert.equal(state(a).writeGrant,null);
  assert.throws(()=>send(a,"different repository",{writeGrant,writeApproval:undefined}));
  await run();
  assert.equal(last(a).status,"failed");
  assert.equal(calls("spawn").length,0);
});

test("a disconnect while awaiting command approval clears the request without replay",async t=>{
  const {legacyGrant,a,send,task,state,mode,run,calls,last}=await fixture(t,{write:true});
  mode("commandDisconnect");
  const prompt="test offline";
  send(a,prompt,{writeApproval:{taskId:task(a).id,cwd:a,prompt,remember:true}});
  legacyGrant(a);
  await run();
  assert.equal(last(a).status,"failed");
  assert.deepEqual(state(a).approvals,[]);
  assert.equal(task(a).native.state,"blocked");
  assert.equal(calls("turn/start").length,1);
  assert.ok(calls(undefined).every(message=>message.result?.decision!=="accept"));
});

test("folder-only grants fence one project and reject escalation on resume",async t=>{
  const {legacyGrant,a,b,thread,mutate,state,task,last,send,add,calls,mode,run}=await fixture(t,{write:true});
  add(b);
  const prompt="check this repository";
  send(a,prompt,{writeApproval:{taskId:task(a).id,cwd:a,prompt,remember:true}});
  legacyGrant(a);
  const writeGrant=state(a).writeGrant;
  const limit={action:"limitFolder",thread,project:a,writeGrant};
  assert.throws(()=>mutate({...limit,project:b}));
  assert.throws(()=>mutate(limit));
  mutate({action:"stop",id:last(a).id});
  mutate(limit);
  assert.equal(state(a).folderOnly,true);
  assert.equal(state(b).folderOnly,false);
  for (const type of ["command","command","missingProfile"]) {
    mode(type);
    send(a,"test",{writeGrant,writeApproval:undefined});
    await run();
    assert.equal(last(a).status,type==="missingProfile"?"failed":"completed",last(a).error);
  }
  assert.equal(calls("turn/start").length,2);
  for (const method of ["thread/start","thread/resume","turn/start"]) {
    for (const params of calls(method)) {
      assert.equal(params.permissions,"deck");
      assert.equal(params.approvalPolicy,"never");
      assert.ok(!params.sandbox && !params.sandboxPolicy);
    }
  }
  assert.deepEqual(calls(undefined).filter(m=>m.id==="cmd").map(m=>m.result.decision),["decline","decline"]);
});

test("revoking a project between workspace review and decision invalidates the patch",async t=>{
  const {a,thread,mutate,state,task,send,run}=await fixture(t,{write:true});
  const taskId=task(a).id,prompt="[fixture:write local]";
  send(a,prompt,{writeApproval:{taskId,cwd:a,prompt,remember:true}});
  await run();
  const cmd={action:"workspace",thread,taskId,project:a,step:"apply",request:randomUUID(),controlRevision:0};
  mutate(cmd);
  const decision=task(a).worktree.review.id;
  mutate({action:"revokeWrite",thread,project:a,writeGrant:state(a).writeGrant});
  assert.throws(()=>mutate({...cmd,decision}));
  assert.equal(existsSync(join(a,"native-edit.txt")),false);
});

test("chat locations use the approved project, remember verified PRs and fence stale lookups", async t=>{
  const {a,b,thread,task,add,revoke,mutate,currentLocation,checkPull}=await fixture(t,{write:true});
  const repo="example/fixture",branch="feature/one";
  function git(dir,...args) {
    return execFileSync("git",args,{cwd:dir,encoding:"utf8",stdio:"pipe"}).trim();
  }
  for (const dir of [a,b]) {
    git(dir,"switch","-c",branch);
    git(dir,"remote","add","origin","https://github.com/"+repo+".git");
  }
  add(b);
  const id=task(a).id;
  const other=task(b).id;
  const request={thread,project:a,taskId:id,repo,branch};
  const location=()=>currentLocation(thread,a,id);
  const sha=git(a,"rev-parse","HEAD");
  assert.equal(location().source,sha);
  assert.equal(location().pull,undefined);
  assert.throws(()=>currentLocation(thread,b,id));
  let calls=0;
  const read=async()=>{
    calls++;
    return JSON.stringify([{number:29,state:"open",head:{ref:branch,repo:{full_name:repo},sha},
      base:{ref:"main",repo:{full_name:repo}}}]);
  };
  await assert.rejects(checkPull({...request,repo:"someone/else"},read));
  await assert.rejects(checkPull({...request,branch:"main"},read));
  assert.equal(calls,0);
  const checked=await checkPull(request,read);
  assert.equal(checked.pull.number,29);
  assert.equal(checked.pull.head,sha);
  const sibling=mutate({action:"newTask",thread,project:a,title:"Next"});
  assert.equal(currentLocation(thread,a,sibling).pull.number,29);
  assert.equal(currentLocation(thread,b,other).pull,undefined);
  assert.equal(calls,1);
  git(a,"switch","-c","feature/two");
  assert.equal(location().pull,undefined);
  git(a,"switch",branch);
  await checkPull(request,async()=>"[]");
  assert.equal(location().pull.number,null);
  await assert.rejects(checkPull({...request,project:b,taskId:other},async()=>{
    revoke(b);
    return read();
  }));
  assert.throws(()=>currentLocation(thread,b,other));
});

test("Fresh CLI reads a clean copy of an approved linked project and never loads its MCP config",async t=>{
  const {a,b,mutate,run,snapshot}=await fixture(t,{readRepo:true});
  const root=join(a,"..");
  const project=join(root,"linked");
  const git=(...args)=>execFileSync("git",args,{cwd:b,encoding:"utf8",stdio:"pipe"}).trim();
  symlinkSync(join(a,"README"),join(b,"unapproved-link"));
  git("add","unapproved-link");
  git("-c","user.name=Fixture","-c","user.email=test@example.invalid","commit","-qm","link");
  git("worktree","add","--detach",project);
  const source=join(project,".codex/config.toml");
  const original=readFileSync(source,"utf8");
  writeFileSync(join(project,"README"),"uncommitted");
  writeFileSync(join(project,"local.txt"),"untracked");
  const thread=mutate({action:"create",profile:{name:"Commando",provider:"codex",folder:a,runner:"exec",
    permissions:{...restricted,config:"personal"},model:"mock-model",instructions:"",memory:"",routine:"",intervalMinutes:0,dailyLimit:null}});
  mutate({action:"addProject",thread,folder:project});
  const view=()=>snapshot(thread,project);
  const send=()=>mutate({action:"send",thread,taskId:view().tasks[0].id,project,requestId:randomUUID(),prompt:"Inspect the project",
    expectedPersonal:view().personal,permissions:{...restricted,config:"personal"}});
  const last=()=>view().turns.at(-1);
  rmSync(join(root,"codex"));
  writeFileSync(join(root,"codex"),`#!${process.execPath}
    const fs=require("node:fs"),args=process.argv;
    if(args.includes("--help")){console.log(${JSON.stringify(codexHelp)});process.exit(0);}
    const prompt=fs.readFileSync(0,"utf8");
    if(!args.includes('default_permissions="deck-read"') || !args.includes("--ignore-user-config") ||
      [".codex",".git","local.txt","unapproved-link"].some(f=>fs.existsSync(f)) ||
      fs.readFileSync("README","utf8").trim()!=="B" || !prompt.includes("Read-only snapshot of commit"))process.exit(2);
    fs.appendFileSync(__dirname+"/read-calls",process.cwd()+"\\n");
    fs.writeFileSync(args[args.indexOf("--output-last-message")+1],"clean");
  `,{mode:0o700});
  const before=git("-C",project,"status","--porcelain");
  const trees=git("worktree","list");
  mkdirSync(join(root,".codex"));
  writeFileSync(join(root,".codex/config.toml"),"unapproved");
  send();
  await run();
  assert.match(last().error,/Project .codex/);
  assert.ok(!existsSync(join(root,"read-calls")));
  rmSync(join(root,".codex/config.toml"));
  mutate({action:"retry",id:last().id,project,permissions:{...restricted,config:"personal"}});
  await run();
  assert.equal(last().answer,"clean",last().error);
  assert.match(last().activity,/Reading commit/);
  const copy=readFileSync(join(root,"read-calls"),"utf8").trim();
  assert.ok(!existsSync(copy));
  assert.equal(view().tasks[0].worktree,null);
  assert.equal(git("-C",project,"status","--porcelain"),before);
  assert.equal(git("worktree","list"),trees);
  assert.equal(readFileSync(source,"utf8"),original);
  assert.equal(readFileSync(join(project,"README"),"utf8"),"uncommitted");
  writeFileSync(source,"changed");
  send();
  await run();
  assert.match(last().error,/unchanged, tracked/);
  rmSync(source);
  symlinkSync(join(b,".codex/config.toml"),source);
  send();
  await run();
  assert.match(last().error,/unchanged, tracked/);
  assert.equal(readFileSync(join(root,"read-calls"),"utf8"),copy+"\n");
});

test("native read-only sessions refuse a missing profile before sending any prompt",async t=>{
  const {a,send,run,last,calls,mode}=await fixture(t);
  mode("missingProfile");
  send(a,"read");
  await run();
  assert.match(last(a).error,/confirm folder isolation/);
  assert.equal(calls("turn/start").length,0);
});

test("native read-only resume refreshes the same private checkout and cleans it after each turn",async t=>{
  const {a,send,run,last,calls,task}=await fixture(t,{readRepo:true});
  send(a,"inspect README");
  await run();
  assert.equal(last(a).status,"completed",last(a).error);
  const first=calls("turn/start")[0];
  assert.notEqual(first.cwd,a);
  assert.ok(!existsSync(first.cwd));
  for (const method of ["thread/start","thread/resume","turn/start"]) {
    for (const params of calls(method)) {
      assert.equal(params.permissions,"deck-read");
      assert.equal(params.approvalPolicy,"never");
      assert.ok(!params.sandbox && !params.sandboxPolicy);
    }
  }
  send(a,"check again");
  await run();
  assert.equal(last(a).status,"completed",last(a).error);
  const next=calls("turn/start")[1];
  assert.equal(next.threadId,first.threadId);
  assert.equal(next.cwd,first.cwd);
  assert.ok(!existsSync(first.cwd));
  assert.equal(task(a).worktree,null);
});

test("primary folders reject private state, filesystem roots and redirected managed workspaces",async t=>{
  const {a,b,dataDir,mutate,state,snapshot,add}=await fixture(t);
  const profile=state().agents[0];
  const create=folder=>mutate({action:"create",profile:{...profile,name:"Helper",folder}});
  for (const folder of ["/",dataDir,process.env.DECK_RESIDENTS_DIR,process.env.HOME]) {
    assert.throws(()=>create(folder),/outside Agent Deck state/);
    assert.throws(()=>add(folder),/outside Agent Deck state/);
  }
  const link=join(dataDir,"workspaces");
  symlinkSync(b,link);
  assert.throws(()=>create(""),/managed workspace/);
  assert.deepEqual(readdirSync(b),[]);
  rmSync(link);
  const id=create("");
  const dedicated=snapshot(id).agents.find(agent=>agent.id===id).folder;
  assert.equal(dedicated,join(dataDir,"workspaces",id));
  assert.throws(()=>add(dedicated),/outside Agent Deck state/);
  assert.throws(()=>create(dedicated),/outside Agent Deck state/);
  assert.ok(create(a));
});

test("approved projects reject nested grants in either order including aliases and preserve siblings",async t=>{
  const {a,b,mutate,state,add,revoke}=await fixture(t);
  const child=join(a,"child"),other=join(b,"child");
  mkdirSync(child);
  mkdirSync(other);
  symlinkSync(child,b+"-alias");
  assert.throws(()=>add(child),/overlap/);
  const alias=join(process.env.HOME,"PROJECT A","child");
  if (existsSync(alias)) assert.throws(()=>add(alias),/overlap/);
  assert.throws(()=>add(b+"-alias"),/overlap/);
  const profile=state().agents[0];
  assert.throws(()=>mutate({action:"create",profile:{...profile,folder:child}}),/overlap/);
  add(other);
  assert.throws(()=>add(b),/overlap/);
  revoke(other);
  add(b);
  assert.deepEqual(state().agents[0].projects,[a,b]);
});

test("overlapping legacy approvals block queued and new work until revoked without deleting history",async t=>{
  const {a,dataDir,thread,send,calls,task,last,state,revoke,run}=await fixture(t);
  const child=join(a,"legacy");
  mkdirSync(child);
  const taskId=task(a).id;
  send(a,"inspect");
  const db=new DatabaseSync(join(dataDir,"state.sqlite"));
  try { db.prepare("INSERT INTO resident_projects(agent,folder) VALUES(?,?)").run(thread,child); }
  finally { db.close(); }
  assert.throws(()=>send(a,"again"),/overlap/);
  await run();
  assert.match(last(a).error,/overlap/);
  assert.equal(calls("spawn").length,0);
  revoke(child);
  assert.equal(task(a).id,taskId);
  assert.equal(state(a).turns.length,1);
  send(a,"after review");
  assert.equal(last(a).status,"queued");
});

test("native snapshot to checkout transitions block incompatible resume and preserve previous work",async t=>{
  const {a,send,run,last,calls,task,reset}=await fixture(t,{readRepo:true});
  send(a,"inspect committed copy");
  await run();
  assert.equal(last(a).status,"completed",last(a).error);
  assert.notEqual(calls("turn/start")[0].cwd,a);
  rmSync(join(a,".codex/config.toml"));
  send(a,"inspect checkout");
  await run();
  assert.match(last(a).error,/checkpoint/);
  assert.equal(task(a).native.state,"blocked");
  assert.equal(calls("thread/resume").length,0);
  assert.equal(calls("turn/start").length,1);
  reset(a);
  send(a,"continue explicitly");
  await run();
  assert.equal(calls("turn/start").at(-1).cwd,a);
});

test("a legacy trusted thread cannot resume after the folder-only transition",async t=>{
  const {a,thread,mutate,legacyGrant,send,run,calls,last,task,state}=await fixture(t,{write:true});
  const prompt="establish legacy task";
  send(a,prompt,{writeApproval:{taskId:task(a).id,cwd:a,prompt,remember:true}});
  legacyGrant(a);
  await run();
  assert.equal(last(a).status,"completed",last(a).error);
  const writeGrant=state(a).writeGrant;
  mutate({action:"limitFolder",thread,project:a,writeGrant});
  send(a,"after restriction",{writeGrant,writeApproval:undefined});
  await run();
  assert.match(last(a).error,/checkpoint/);
  assert.equal(calls("thread/resume").length,0);
  assert.equal(calls("turn/start").length,1);
});

test("agent preferences cross projects only with consent, and losing source access hides them",async t=>{
  const {a,b,thread,mutate,add,revoke,state,send}=await fixture(t);
  add(b);
  send(b,"/remember Prefer terse release summaries");
  const {id,revision}=state(b).facts[0];
  assert.deepEqual(state(a).inherited,[]);
  mutate({action:"shareMemory",project:b,thread,id,revision,audience:"agent"});
  assert.equal(state(a).inherited[0].text,"Prefer terse release summaries");
  send(a,"/recall release");
  assert.match(state(a).turns.at(-1).answer,/terse release/);
  revoke(b);
  assert.deepEqual(state(a).inherited,[]);
  send(a,"/recall release");
  assert.equal(state(a).turns.at(-1).answer,"No matching memories.");
});

test("a Native worktree write keeps running during an isolated side question",async t=>{
  const {a,send,state,mutate,run,last}=await fixture(t,{write:true});
  send(a,"[fixture:write alpha] [fixture:hold]");
  await run(async until=>{
    await until(()=>last(a).activity.includes("Inspecting workspace"));
    send(a,"What is our build command?",{alongside:true,permissions:restricted,writeApproval:undefined});
    await until(()=>last(a).status==="completed" || last(a).status==="failed");
    assert.equal(last(a).answer,"Separate read",last(a).error);
    assert.equal(state(a).turns[0].status,"running");
    mutate({action:"stop",id:state(a).turns[0].id});
    await until(()=>!state().capacity.running);
  },input=>{
    if (input.turn.runner==="native") return runTurn(input);
    assert.deepEqual(input.turn.permissions,restricted);
    assert.equal(input.agent.folder,a);
    assert.equal(input.readCheckout,true);
    return "Separate read";
  });
});

test("independent jobs need their own approval and run beside a held Native write",async t=>{
  const {a,send,state,mutate,run,last,task}=await fixture(t,{write:true});
  send(a,"[fixture:write alpha] [fixture:hold]");
  await run(async until=>{
    await until(()=>last(a).activity.includes("Inspecting workspace"));
    const requestId=randomUUID(),prompt="Fix the docs too [fixture:write beta]";
    const options={independent:true,requestId};
    assert.throws(()=>send(a,prompt,options),/approve/);
    assert.equal(state(a).tasks.length,1);
    options.writeApproval={taskId:requestId,cwd:a,prompt};
    assert.equal(send(a,prompt,options),requestId);
    assert.equal(send(a,prompt,options),requestId);
    assert.equal(last(a).parentTask,task(a).id);
    await until(()=>["completed","failed"].includes(last(a).status));
    assert.equal(last(a).status,"completed",last(a).error);
    assert.equal(state(a).turns[0].status,"running");
    assert.notEqual(state(a).tasks.find(k=>k.id===requestId).worktree.path,task(a).worktree.path);
    mutate({action:"stop",id:state(a).turns[0].id});
    await until(()=>!state().capacity.running);
  });
});

test("stopped Native side questions keep their restricted runner across retries",async t=>{
  const {a,send,mutate,last,run,state}=await fixture(t,{write:true});
  send(a,"What is the build command?",{alongside:true,permissions:restricted,writeApproval:undefined});
  for(let i=0;i<2;i++) {
    const {id}=last(a);
    mutate({action:"stop",id});
    mutate({action:"retry",id,runner:"exec",permissions:restricted,project:a});
  }
  await run(undefined,input=>{
    assert.equal(input.turn.runner,"exec");
    assert.deepEqual(input.turn.permissions,restricted);
    return "Isolated retry";
  });
  assert.deepEqual(state(a).turns.map(t=>t.status),["stopped","stopped","completed"]);
  assert.equal(last(a).answer,"Isolated retry");
});
