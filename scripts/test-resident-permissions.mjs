import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { restricted } from "./resident-permissions.mjs";
import { runNative } from "./resident-native.mjs";

const personal = {...restricted,config:"personal"};
const writer = {...personal,files:"write"};

async function fixture(t,cloud=false) {
  const root = realpathSync(mkdtempSync(join(tmpdir(),"deck-grant-")));
  const folder = join(root,"repo");
  const before = process.env;
  mkdirSync(folder);
  process.env = {HOME:root,CODEX_HOME:root,DECK_RESIDENTS_DIR:join(root,"data"),PATH:before.PATH,
    ...(cloud && {DECK_WORKSPACE:folder})};
  t.after(()=>{process.env=before;rmSync(root,{recursive:true,force:true});});
  writeFileSync(join(root,"config.toml"),'model="local-default"\nmodel_reasoning_effort="low"\napi_key="NEVER_EXPOSE"');
  const api = await import("./residents.mjs?"+randomUUID());
  const {mutate,snapshot}=api;
  const create = (permissions,other={})=>mutate({action:"create",profile:{
    name:"Dev",provider:"codex",folder,model:"",instructions:"",memory:"",routine:"",intervalMinutes:0,permissions,...other,
  }});
  const edit = (id,permissions)=>{
    const agent=snapshot().agents.find(a=>a.id===id);
    mutate({action:"edit",id,profile:{...agent,permissions},expectedRoute:agent});
  };
  const send = (thread,permissions,extra={})=>mutate({action:"send",thread,prompt:"hello",requestId:randomUUID(),
    permissions,expectedPersonal:snapshot().personal,...extra});
  const sql = statement=>{
    const db = new DatabaseSync(join(api.dataDir,"state.sqlite"));
    try { db.exec(statement); } finally { db.close(); }
  };
  async function run(fn,remote) {
    const stop=new AbortController();
    const done=api.runWorker(fn,{remote,tickMs:5,signal:stop.signal,availableMemory:()=>2**32});
    try {
      const end = Date.now()+15000;
      while (snapshot().capacity.running || snapshot().capacity.queued) {
        if (Date.now()>end) assert.fail("worker stalled");
        await sleep(10);
      }
    } finally { stop.abort(); await done; }
  }
  return {...api,folder,create,edit,send,sql,run};
}

test("legacy profiles and jobs stay restricted, stale grants and model overrides are checked",async t=>{
  const {create,send,edit,sql,snapshot,run,mutate}=await fixture(t);
  const id=create();
  // Exercise the unchanged default path. A standalone greeting now requests low effort.
  send(id,undefined,{prompt:"What is in this folder?"});
  sql(`UPDATE agents SET profile=json_remove(profile,'$.permissions');
    ALTER TABLE turns DROP COLUMN permissions; ALTER TABLE turns DROP COLUMN profileModel;`);
  assert.deepEqual(snapshot(id).turns[0].permissions,restricted);
  assert.deepEqual(snapshot(id).agents[0].permissions,restricted);
  const calls=[];
  const provider=async({turn})=>{calls.push([turn.model,turn.effort]);return "ok";};
  await run(provider);
  edit(id,personal);
  assert.throws(()=>send(id),/Permissions/);
  assert.throws(()=>send(id,personal,{expectedPersonal:{model:"old"}}),/defaults changed/);
  assert.throws(()=>mutate({action:"edit",id,profile:snapshot().agents[0]}),/Permissions/);
  send(id,personal,{prompt:"What is in this folder?"});
  send(id,personal,{prompt:"/status"});
  const pinned=create(personal,{model:"override"});
  send(pinned,personal,{prompt:"debug this issue"});
  await run(provider);
  assert.deepEqual(calls,[["",""],["local-default","low"],["override","high"]]);
  assert.ok(!JSON.stringify(snapshot(id)).includes("NEVER_EXPOSE"));
  send(id,personal);
  edit(id,restricted);
  const last=snapshot(id).turns.at(-1);
  assert.equal(last.status,"stopped");
  assert.throws(()=>mutate({action:"retry",id:last.id,permissions:restricted}),/Permissions/);
  send(id);
  sql(`UPDATE agents SET profile=json_set(profile,'$.permissions.files','write')`);
  await run(provider);
  assert.equal(calls.length,3);
  assert.match(snapshot(id).turns.at(-1).error,/Permissions/);
});

test("groups, routines and helper follow-ups never inherit direct grants",async t=>{
  const {create,send,snapshot,mutate,run,sql}=await fixture(t);
  const a=create(writer,{routine:"inspect",intervalMinutes:15}), b=create(writer);
  const room=mutate({action:"group",members:[a,b],name:"Room"});
  send(room);
  mutate({action:"delegate",thread:a,taskId:snapshot(a).tasks[0].id,prompt:"Check",requestId:randomUUID(),
    expectedRoutes:[{id:b,model:"",provider:"codex"}]});
  const child=snapshot(b).tasks[1].id;
  send(b,restricted,{taskId:child});
  assert.throws(()=>send(b,writer,{taskId:child}),/Permissions/);
  sql("UPDATE agents SET nextRun="+Date.now()+" WHERE nextRun IS NOT NULL");
  const calls=[];
  await run(async({agent})=>{calls.push(agent.permissions);return "ok";});
  assert.deepEqual(calls,Array(5).fill(restricted));
});

test("cloud refuses local profile settings and never discloses defaults",async t=>{
  const {create,snapshot}=await fixture(t,true);
  assert.equal(snapshot().personal,null);
  assert.throws(()=>create(personal),/Permissions/);
  assert.throws(()=>create(writer),/Permissions/);
});

test("approved edits, cancellation, restart, explicit retry and read follow-up reuse one tree",async t=>{
  const {create,edit,send,mutate,folder,snapshot,run,sql}=await fixture(t);
  const git=(...args)=>execFileSync("git",args,{cwd:folder,stdio:"pipe"});
  git("init");
  const file=join(folder,"notes");
  writeFileSync(file,"base\n");
  git("add",".");
  git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-m","init");
  writeFileSync(file,"private\n");
  const id=create(writer), taskId=snapshot(id).tasks[0].id;
  const prompt="Edit the file notes";
  const writeApproval={taskId,cwd:folder,prompt};
  assert.throws(()=>send(id,writer,{prompt}),/approve/);
  assert.throws(()=>send(id,writer,{prompt,writeApproval:{...writeApproval,cwd:"/"}}),/approve/);
  assert.throws(()=>send(id,writer,{prompt:"git push",writeApproval}),/approval/);
  send(id,writer,{prompt,writeApproval});
  let dir;
  await run(async({agent,turn,verifyLaunch})=>{
    dir=agent.folder;
    writeFileSync(join(dir,"notes"),"recoverable\n");
    mutate({action:"stop",id:turn.id});
    assert.throws(verifyLaunch,/stopped/);
    return "late";
  });
  const task=()=>snapshot(id).tasks[0].worktree;
  assert.equal(task().state,"stopped");
  assert.match(task().diff,/recoverable/);
  const retry={action:"retry",id:snapshot(id).turns[0].id,permissions:writer};
  assert.throws(()=>mutate(retry),/approve/);
  mutate({...retry,writeApproval});
  const seen=[];
  await run(async({agent,onActivity})=>{
    seen.push(agent.folder);
    onActivity("Tests passed (exit 0)");
    return "done";
  });
  assert.match(task().checks,/Tests passed/);
  send(id,writer,{prompt,writeApproval});
  sql("UPDATE turns SET status='running' WHERE status='queued'");
  await run(async()=>"unexpected");
  assert.equal(task().state,"interrupted");
  assert.equal(snapshot(id).turns.at(-1).status,"failed");
  edit(id,restricted);
  send(id);
  await run(async({agent})=>{seen.push(agent.folder);return "ok";});
  assert.deepEqual(seen,[dir,dir]);
  assert.notEqual(dir,folder);
  assert.equal(readFileSync(file,"utf8"),"private\n");
  assert.equal(readFileSync(join(dir,"notes"),"utf8"),"recoverable\n");
});

test("two simulated CLI turns edit and test independent task copies without changing the checkout",async t=>{
  const {create,send,mutate,folder,snapshot,run}=await fixture(t);
  const {runTurn}=await import("./resident-provider.mjs");
  const {codexHelp}=await import("./fixtures/codex-help.mjs");
  const git=(...args)=>execFileSync("git",args,{cwd:folder,stdio:"pipe"});
  git("init");
  writeFileSync(join(folder,"value.cjs"),"module.exports=0\n");
  git("add",".");
  git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","-m","init");
  const bin=process.env.HOME;
  process.env.PATH=bin+":"+process.env.PATH;
  writeFileSync(join(bin,"codex"),`#!${process.execPath}
    const args=process.argv;
    if (args.includes("--help")) {console.log(${JSON.stringify(codexHelp)});process.exit();}
    const fs=require("node:fs");
    const input=fs.readFileSync(0,"utf8");
    const n=input.includes("first change")?1:2;
    if (!args.includes('default_permissions="deck"') || require(process.cwd()+"/value.cjs")!==0) process.exit(1);
    fs.writeFileSync("value.cjs","module.exports="+n+"\\n");
    require("node:child_process").execFileSync(process.execPath,["-e","require('node:assert').equal(require('./value.cjs'),"+n+")"]);
    console.log(JSON.stringify({type:"item.completed",item:{type:"command_execution",command:"node --test",exit_code:0}}));
    fs.writeFileSync(args[args.indexOf("--output-last-message")+1],"verified");
  `,{mode:0o700});
  const thread=create(writer);
  mutate({action:"newTask",thread,title:"Separate"});
  for (const [index,task] of snapshot(thread).tasks.entries()) {
    const prompt=index===0 ? "first change" : "second change";
    const taskId=task.id;
    send(thread,writer,{taskId,prompt,writeApproval:{taskId,cwd:folder,prompt}});
  }
  await run(runTurn);
  const {turns,tasks}=snapshot(thread);
  assert.deepEqual(turns.map(t=>t.answer),["verified","verified"],JSON.stringify(turns));
  assert.notEqual(tasks[0].worktree.path,tasks[1].worktree.path);
  tasks.forEach(({worktree},i)=>{
    assert.match(worktree.checks,/Tests passed/);
    assert.equal(readFileSync(join(worktree.path,"value.cjs"),"utf8"),"module.exports="+(i+1)+"\n");
  });
  assert.equal(git("status","--porcelain").toString(),"");
});

test("checkout approval is single-use, task scoped and blocked by pending turns or permission changes",async t=>{
  const {folder,create,send,mutate,snapshot,run,edit}=await fixture(t);
  const git=(...args)=>execFileSync("git",args,{cwd:folder,stdio:"pipe"});
  git("init","-b","main");
  git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","--allow-empty","-m","init");
  const thread=create(writer);
  const task=()=>snapshot(thread).tasks[0];
  const taskId=task().id;
  const command={action:"workspace",request:randomUUID(),step:"apply",project:folder,thread,taskId,controlRevision:0};
  send(thread,writer,{writeApproval:{taskId,cwd:folder,prompt:"hello"}});
  assert.throws(()=>mutate(command),/pending/);
  await run(async({agent})=>{
    writeFileSync(join(agent.folder,"change.txt"),"reviewed\n");
    return "done";
  });
  assert.ok(task().worktree.taskBranch.startsWith("deck/task-"));
  mutate(command);
  const cancelled=task().worktree.review.id;
  mutate({...command,action:"cancelWorkspaceReview",decision:cancelled});
  assert.equal(task().worktree.review,null);
  assert.throws(()=>mutate({...command,decision:cancelled}),/Review/);
  mutate(command);
  const obsolete=task().worktree.review.id;
  edit(thread,restricted);
  edit(thread,writer);
  assert.throws(()=>mutate({...command,decision:obsolete}),/Review/);
  mutate(command);
  const decision=task().worktree.review.id;
  assert.throws(()=>mutate({...command,project:"/",decision}),/revoked/);
  assert.throws(()=>mutate({...command,controlRevision:1,decision}),/Session changed/);
  mutate({...command,decision});
  assert.equal(readFileSync(join(folder,"change.txt"),"utf8"),"reviewed\n");
  assert.throws(()=>mutate({...command,decision}),/Review/);
  edit(thread,restricted);
  assert.throws(()=>mutate(command),/workspace write/);
});

test("one-time command decisions expire on script changes while awaiting review",async t=>{
  const {folder,create,send,mutate,snapshot,run}=await fixture(t);
  const git=(...args)=>execFileSync("git",args,{cwd:folder,stdio:"pipe"});
  git("init","-b","main");
  git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","--allow-empty","-m","init");
  writeFileSync(join(process.env.HOME,"auth.json"),JSON.stringify({auth_mode:"chatgpt",tokens:{access_token:"fake",account_id:"workspace"}}));
  const thread=create(writer,{runner:"native"});
  const taskId=snapshot(thread).tasks[0].id;
  send(thread,writer,{runner:"native",writeApproval:{taskId,cwd:folder,prompt:"hello"}});
  const results=[];
  await run(async({agent,requestCommand,signal})=>{
    const cwd=agent.folder,command="/bin/zsh -c 'npm test'";
    for (const change of [true,false]) {
      const result=requestCommand({command,cwd,signal});
      const [pending]=snapshot(thread).approvals;
      assert.equal(pending.command,command);
      if (change) writeFileSync(join(cwd,"package.json"),'{"scripts":{"test":"echo changed"}}\n');
      const decision={action:"decideCommand",thread,taskId,project:folder,id:pending.id,allow:true,controlRevision:0};
      mutate(decision);
      assert.throws(()=>mutate(decision),/resolved/);
      results.push(await result);
    }
    return "done";
  });
  assert.deepEqual(results,[false,true]);

  const bin=process.env.HOME;
  symlinkSync(process.execPath,join(bin,"node"));
  symlinkSync(new URL("./fixtures/fake-app-server.mjs",import.meta.url),join(bin,"codex"));
  writeFileSync(join(bin,"native-mode.json"),JSON.stringify({mode:"commandDisconnect",command:"/bin/zsh -c 'npm test'"}));
  send(thread,writer,{runner:"native",writeApproval:{taskId,cwd:folder,prompt:"hello"}});
  await run(input=>{
    const home=input.native.home;
    return runNative({...input,env:{HOME:home,CODEX_HOME:join(home,".codex"),PATH:bin},flags:[],prompt:"check"});
  });
  const state=snapshot(thread);
  assert.equal(state.turns.at(-1).status,"failed");
  assert.match(state.turns.at(-1).activity,/Waiting for command approval/);
  assert.deepEqual(state.approvals,[]);
  assert.equal(state.tasks[0].native.state,"blocked");
  const log=readFileSync(join(bin,"native-calls.jsonl"),"utf8").trim().split("\n").map(line=>JSON.parse(line));
  assert.equal(log.filter(e=>e.method==="turn/start").length,1);
  assert.ok(log.every(e=>e.result?.decision!=="accept"));
});

test("folder-only worker denies host commands on resume and accepts only exact tested content",async t=>{
  const {folder,create,send,mutate,snapshot,run}=await fixture(t);
  const git=(...args)=>execFileSync("git",args,{cwd:folder,stdio:"pipe"});
  git("init","-b","main");
  git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","--allow-empty","-m","init");
  git("remote","add","origin","https://github.com/example/task.git");
  const bin=process.env.HOME;
  symlinkSync(process.execPath,join(bin,"node"));
  symlinkSync(new URL("./fixtures/fake-app-server.mjs",import.meta.url),join(bin,"codex"));
  writeFileSync(join(bin,"auth.json"),JSON.stringify({auth_mode:"chatgpt",tokens:{access_token:"fake",account_id:"workspace"}}));
  const thread=create(writer,{runner:"native"});
  const state=()=>snapshot(thread);
  const taskId=state().tasks[0].id;
  send(thread,writer,{runner:"native",writeApproval:{taskId,cwd:folder,prompt:"hello",remember:true}});
  const {writeGrant}=state();
  mutate({action:"stop",id:state().turns.at(-1).id});
  mutate({action:"limitFolder",thread,project:folder,writeGrant});
  const review={action:"workspace",step:"prepare",request:randomUUID(),thread,project:folder,taskId,controlRevision:0};
  const command="/bin/zsh -c 'npm test'";
  for (const config of [{mode:"testEvidence",command:command+" && git push"},
    {mode:"command",command},{mode:"testEvidence",command},{mode:"missingProfile"}]) {
    writeFileSync(join(bin,"native-mode.json"),JSON.stringify(config));
    send(thread,writer,{runner:"native",writeGrant,prompt:"[fixture:write checked]"});
    await run(input=>{
      assert.equal(input.folderOnly,true);
      assert.equal(input.requestCommand,undefined);
      const home=input.native.home;
      return runNative({...input,env:{HOME:home,CODEX_HOME:join(home,".codex"),PATH:bin},flags:[],prompt:input.turn.prompt});
    });
    const latest=state().turns.at(-1);
    if (config.mode==="missingProfile") {
      assert.equal(latest.status,"failed");
      assert.match(latest.error,/folder isolation/);
    } else {
      assert.equal(latest.status,"completed",latest.error);
      if (config.mode==="testEvidence" && config.command===command) {
        mutate(review);
        const tree=state().tasks[0].worktree;
        assert.match(tree.review.review.diff,/\+checked/);
        writeFileSync(join(tree.path,"native-edit.txt"),"changed after test\n");
        assert.throws(()=>mutate({...review,decision:tree.review.id}),/tests/);
      } else assert.throws(()=>mutate(review),/tests/);
    }
  }
  const log=readFileSync(join(bin,"native-calls.jsonl"),"utf8").trim().split("\n").map(line=>JSON.parse(line));
  assert.deepEqual(log.filter(e=>e.id==="cmd").map(e=>e.result.decision),["decline"]);
  assert.equal(log.filter(e=>e.method==="turn/start").length,3);
  for (const e of log.filter(e=>["thread/start","thread/resume","turn/start"].includes(e.method))) {
    assert.equal(e.params.approvalPolicy,"never");
    assert.equal(e.params.permissions,"deck");
  }
});

test("context routing never turns a follow-up into workspace or delivery approval",async t=>{
  const {folder,create,send,mutate,snapshot}=await fixture(t);
  const thread=create(writer);
  const task=()=>snapshot(thread).tasks[0];
  const taskId=task().id;
  const prompt="do it";
  const writeApproval={taskId,cwd:folder,prompt};
  mutate({...task(),action:"checkpoint",nextActions:"Refactor the worker"});
  assert.throws(()=>send(thread,writer,{prompt}),/approve/);
  assert.throws(()=>send(thread,writer,{prompt,writeApproval:{...writeApproval,prompt:"Refactor the worker"}}),/approve/);
  send(thread,writer,{prompt,writeApproval});
  const [turn]=snapshot(thread).turns;
  assert.equal(turn.effort,"high");
  assert.equal(turn.prompt,prompt);
  assert.deepEqual(turn.permissions,writer);
  mutate({action:"stop",id:turn.id});
  mutate({...task(),action:"reasoning",reasoning:"low"});
  mutate({...task(),action:"checkpoint",nextActions:"Open a pull request"});
  assert.throws(()=>send(thread,writer,{prompt,writeApproval}),/separate approval/);
  assert.throws(()=>send(thread,writer,{prompt,writeApproval,expectedContext:"forged"}),/context changed/);
  assert.equal(snapshot(thread).capacity.queued,0);
});

test("PR review hints never imply permission, and distinguish updating the head from merging into main",async()=>{
  const {suggestPR}=await import("./resident-routing.mjs");
  assert.equal(suggestPR("implenent step 6 and merge w the exisitng PR 12"),12);
  assert.equal(suggestPR("update pull request #72"),72);
  assert.equal(suggestPR("$ship pr #26"),26);
  assert.equal(suggestPR("/ship pr"),0);
  assert.equal(suggestPR("$ship"),0);
  assert.equal(suggestPR("Push the changes to PR 6. Do not merge into main."),6);
  for (const prompt of ["merge PR #12 into main","/ship main","do not push to PR 12",
    "do it","update PR #7 and PR #8","read PR #5","can I update PR #3?"]) {
    assert.equal(suggestPR(prompt),null,prompt);
  }
});

test("direct operator approval can update one existing PR only on tested, ready changes in that run",async t=>{
  const {folder,create,send,taskOptions,snapshot,run,mutate}=await fixture(t);
  const git=(...args)=>execFileSync("git",args,{cwd:folder,encoding:"utf8"}).trim();
  git("init","-b","feature/ui");
  git("-c","user.name=Test","-c","user.email=t@example.invalid","commit","--allow-empty","-m","init");
  git("remote","add","origin","https://github.com/example/task.git");
  writeFileSync(join(process.env.HOME,"auth.json"),JSON.stringify({auth_mode:"chatgpt",tokens:{access_token:"fake",account_id:"workspace"}}));
  const thread=create(writer,{runner:"native"});
  const state=()=>snapshot(thread);
  const taskId=state().tasks[0].id;
  const preview=()=>taskOptions("pr-preview",thread,folder,taskId);
  assert.throws(()=>taskOptions("pr-preview",thread,process.env.HOME,taskId));
  const prompt="Implement navigation and merge with existing PR 72";
  const request={taskId,project:folder,runner:"native",prompt,writeApproval:{taskId,cwd:folder,prompt}};
  const prApproval={...preview(),number:72};
  const base=git("rev-parse","HEAD");
  assert.equal(prApproval.base,base);
  assert.throws(()=>send(thread,writer,{...request,prApproval:{...prApproval,number:7}}),/one existing/);
  assert.throws(()=>send(thread,writer,{...request,prApproval:{...prApproval,branch:"main"}}),/target/);
  assert.throws(()=>send(thread,writer,{...request,prApproval,prompt:"hello",writeApproval:{...request.writeApproval,prompt:"hello"}}),/one existing/);
  const calls=[];
  let head=base;
  const repo={full_name:"example/task",default_branch:"main"};
  const remote=async (cwd,program,args)=>{
    calls.push(program);
    if (program==="git") { head=args.at(-1).split(":")[0]; return ""; }
    return JSON.stringify({number:72,draft:false,merged:false,state:"open",
      head:{repo,ref:"feature/ui",sha:head},base:{repo,ref:"main",sha:base}});
  };
  const latest=()=>state().turns.at(-1);
  const ready="Ready for delivery\nDECK_PR_READY";
  send(thread,writer,request);
  await run(()=>ready,remote);
  assert.equal(latest().prUpdate,undefined);
  send(thread,writer,{...request,prApproval:{...preview(),number:72}});
  await run(()=>"More work needed",remote);
  assert.match(latest().prUpdate.issue,/not mark/);
  send(thread,writer,{...request,prApproval:{...preview(),number:72}});
  await run(({agent})=>{writeFileSync(join(agent.folder,"ui.txt"),"updated\n");return ready;},remote);
  assert.match(latest().prUpdate.issue,/tests/);
  assert.deepEqual(calls,[]);
  const id=randomUUID();
  const approved={...request,requestId:id,prApproval:{...preview(),number:72}};
  assert.ok(approved.prApproval.diff.includes("ui.txt"));
  send(thread,writer,approved);
  send(thread,writer,approved);
  assert.throws(()=>send(thread,writer,{...approved,requestId:randomUUID()}),/finish/);
  await run(({prNumber,onTest,personalSkills})=>{
    assert.equal(prNumber,72);
    assert.equal(personalSkills,true);
    onTest("suite",false,false,"npm test");
    onTest("suite",true,true,"npm test");
    return ready;
  },remote);
  assert.equal(latest().status,"completed",latest().error);
  assert.equal(latest().prUpdate.head,head,latest().prUpdate.issue);
  assert.equal(latest().answer,"Ready for delivery");
  assert.deepEqual(calls,["gh","git","gh"]);
  assert.notEqual(head,base);
  assert.equal(git("rev-parse","HEAD"),base);
  send(thread,writer,approved);
  assert.equal(state().capacity.queued,0);
  send(thread,writer,{...request,prApproval:{...preview(),number:72}});
  mutate({action:"stop",id:latest().id});
  mutate({action:"retry",id:latest().id,runner:"native",permissions:writer,writeApproval:request.writeApproval});
  assert.equal(latest().prUpdate,undefined);
  await run(()=>ready,remote);
  assert.deepEqual(calls,["gh","git","gh"]);
});
