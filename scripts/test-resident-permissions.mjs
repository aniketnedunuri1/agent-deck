import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { restricted } from "./resident-permissions.mjs";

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
  async function run(fn) {
    const stop=new AbortController();
    const done=api.runWorker(fn,{tickMs:5,signal:stop.signal,availableMemory:()=>2**32});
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
  send(id);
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
  send(id,personal);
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
    if (!args.includes("workspace-write") || require(process.cwd()+"/value.cjs")!==0) process.exit(1);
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
