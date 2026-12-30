import assert from "node:assert/strict";
import ghostty from "../desktop/ghostty.cjs";
import {clean,message,selectTask} from "./deck-terminal.mjs";
import { createHash,randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { cloudWrite, createProject } from "./resident-cloud.mjs";
import { restricted } from "./resident-permissions.mjs";

const write={...restricted,files:"write"};
const result={answer:"blue",error:"",durationMs:100,inputTokens:1,outputTokens:1};

async function fixture(t) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),"deck-shared-")));
  const dir=name=>{const folder=join(root,name);mkdirSync(folder);return folder;};
  const before=process.env;
  t.after(()=>{process.env=before;rmSync(root,{recursive:true,force:true});});
  const primary=dir("Primary"), projects=dir("projects"), state=dir("state");
  process.env={DECK_WORKSPACE:primary,DECK_PROJECTS_DIR:projects,DECK_RESIDENTS_DIR:state,
    DECK_OUTBOUND_WORKER:"1",DECK_MANAGED_WORKER:"1"};
  const load=()=>import("./residents.mjs?"+randomUUID());
  const api=await load();
  const second=createProject("Project B",[]);
  const agent=api.mutate({action:"create",profile:{name:"Any name",provider:"codex",model:"",
    folder:primary,memory:"private",instructions:"role",routine:"",intervalMinutes:0}});
  api.mutate({action:"addProject",thread:agent,folder:second});
  const chat=api.mutate({action:"chat",provider:"codex",project:second});
  const send=(thread,project,extra={})=>{
    const taskId=api.snapshot(thread,project).tasks[0].id;
    api.mutate({action:"send",thread,project,taskId,requestId:randomUUID(),prompt:"Review",...extra});
  };
  const owner=randomUUID();
  let now=Date.now(),sequence=0;
  const poll=(jobs=[])=>api.exchangeWorker({owner,sequence:++sequence,jobs,availableMemory:2**33,workspace:primary,projectsRoot:projects},now+=1100).work;
  return {...api,load,agent,chat,primary,second,projects,state,send,poll};
}

test("a new agent, a regular chat and two projects retain independent context after reopening the deck",async t=>{
  const {agent,chat,primary,second,send,poll,mutate,load}=await fixture(t);
  send(agent,second);
  send(chat,second);
  const jobs=poll();
  assert.equal(jobs.length,2);
  for (const job of jobs) {
    assert.equal(job.agent.folder,second);
    assert.equal(job.agent.memory,"");
  }
  assert.ok(jobs[1].agent.chat);
  poll(jobs.map(({turn})=>({id:turn.id,result})));
  mutate({action:"remember",thread:agent,project:second,sourceTurnId:jobs[0].turn.id,text:"Color"});
  const reopened=await load();
  assert.equal(reopened.snapshot(agent,second).facts[0].text,"Color");
  assert.equal(reopened.snapshot(chat,second).facts.length,0);
  assert.equal(reopened.snapshot(agent,primary).turns.length,0);
  send(agent,primary);
  const [work]=poll();
  assert.equal(work.agent.memory,"private");
  assert.deepEqual(work.facts,[]);
  assert.deepEqual(work.history,[]);
});

test("cloud writes require matching approval and serialize access across agent types",async t=>{
  const {snapshot,agent,chat,second,primary,send,poll}=await fixture(t);
  const taskId=snapshot(agent,second).tasks[0].id;
  const approval={taskId,cwd:second,prompt:"Review"};
  for(const change of [{taskId:"wrong"},{cwd:primary},{prompt:"Other"},{remember:true}]) {
    assert.throws(()=>send(agent,second,{permissions:write,writeApproval:{...approval,...change}}));
  }
  assert.throws(()=>send(agent,second,{permissions:write}));
  send(agent,second,{permissions:write,writeApproval:approval});
  send(chat,second);
  const work=poll();
  assert.equal(work.length,1);
  const [job]=work;
  cloudWrite(job.agent,job.turn);
  for(const change of [{source:"routine"},{thread:"other"},{provider:"claude"},{runner:"native"},{permissions:restricted}])
    assert.throws(()=>cloudWrite(job.agent,{...job.turn,...change}));
  const [next]=poll([{id:job.turn.id,result}]);
  assert.equal(next.turn.agent,chat);
  assert.equal(next.turn.permissions.files,"read");
});

test("uploads, re-grants and queued jobs reject escapes, replacement links and unapproved folders",async t=>{
  const {snapshot,agent,second,state,projects,send,poll,mutate}=await fixture(t);
  for (const path of ["../escape","app/../../data","app/.env","app/.codex/config.toml","a/./b","a\\b"]) {
    assert.throws(()=>createProject("Example",[{path,content:""}]));
  }
  assert.throws(()=>createProject("Project B",[]));
  assert.throws(()=>createProject("../escape",[]));
  const link=join(projects,"Alias");
  symlinkSync(state,link);
  for(const folder of [link,state,projects,join(projects,"..","state")]) {
    assert.throws(()=>mutate({action:"addProject",thread:agent,folder}));
    assert.throws(()=>mutate({action:"chat",project:folder,provider:"codex"}));
  }
  send(agent,second);
  renameSync(second,second+" old");
  symlinkSync(state,second);
  assert.deepEqual(poll(),[]);
  assert.equal(snapshot(agent,second).turns[0].status,"failed");
});

test("an offline Mac import preserves task context without exporting permissions or replaying jobs",async t=>{
  const {snapshot,agent,primary,second,send,poll,mutate,dataDir}=await fixture(t);
  const {exportHistory,importHistory}=await import("./shared-history.mjs");
  const {DatabaseSync}=await import("node:sqlite");
  const file=join(dataDir,"state.sqlite");
  process.env.DECK_PROJECT_NAME="Primary";
  const mapping={[primary]:"Primary",[second]:"Project B"};
  send(agent,primary);
  assert.throws(()=>exportHistory(file,mapping),/pending/);
  const [job]=poll();
  poll([{id:job.turn.id,result}]);
  mutate({action:"remember",thread:agent,project:primary,sourceTurnId:job.turn.id,text:"Color"});
  const bundle=exportHistory(file,mapping);
  assert.ok(!JSON.stringify(bundle).includes(primary));
  assert.ok(!JSON.stringify(bundle).includes("permissions"));
  const original=process.env;
  const state=join(original.DECK_RESIDENTS_DIR,"destination");
  mkdirSync(state);
  process.env={...original,DECK_RESIDENTS_DIR:state};
  try {
    const cloud=await import("./residents.mjs?"+randomUUID());
    const target=cloud.mutate({action:"create",profile:{name:"Any name",provider:"codex",model:"",
      folder:primary,memory:"cloud",instructions:"role",routine:"",intervalMinutes:0}});
    const projects=cloud.snapshot().projects;
    const db=new DatabaseSync(join(cloud.dataDir,"state.sqlite"));
    try {
      assert.throws(()=>importHistory(db,bundle,projects),/pair/i);
      const pairs={[agent]:target};
      assert.equal(importHistory(db,bundle,projects,pairs),3);
      assert.equal(importHistory(db,bundle,projects,pairs),0);
    } finally {db.close();}
    const view=cloud.snapshot(target,primary);
    assert.equal(view.agents.length,2);
    assert.equal(view.agents[0].memory,"cloud\n\nprivate");
    assert.equal(view.facts[0].text,"Color");
    assert.equal(view.turns[0].id,snapshot(agent,primary).turns[0].id);
    assert.equal(view.tasks.length,2);
    assert.equal(view.capacity.queued,0);
    assert.equal(view.tasks[1].latestTurnId,job.turn.id);
  } finally {process.env=original;}
});

test("classic cards sync across clients without altering the underlying agent or transcript",async t=>{
  const {agent,second,poll,mutate,load,snapshot,dashboard}=await fixture(t);
  const thread=mutate({action:"chat",project:second,provider:"codex",prompt:"Check colors"});
  const row=dashboard().rows.find(r=>r.thread===thread);
  const change=(change,extra={})=>mutate({action:"chatCard",id:row.taskId,change,...extra});
  assert.throws(()=>change("close"));
  const [job]=poll();
  assert.equal(job.turn.prompt,"Check colors");
  assert.equal(job.turn.permissions.files,"read");
  poll([{id:job.turn.id,result}]);
  const other=await load();
  const card=()=>other.dashboard().rows.find(r=>r.taskId===row.taskId);
  assert.equal(card().unseen,job.turn.createdAt);
  assert.throws(()=>change("read",{seen:Date.now()+10000}));
  change("read",{seen:job.turn.createdAt});
  assert.equal(card().unseen,undefined);
  change("rename",{name:"Palette"});
  assert.equal(card().label,"Palette");
  change("close");
  assert.equal(card().closed,true);
  change("restore");
  assert.equal(card().closed,false);
  assert.equal(other.snapshot(thread,second).turns[0].answer,result.answer);
  assert.throws(()=>change("rename",{id:snapshot(agent,second).tasks[0].id,name:"Wrong target"}));
});

test("Reviewer runs once in a fresh read-only session after a successful builder",async t=>{
  const {mutate,poll,second}=await fixture(t);
  const task={action:"chat",project:second,provider:"codex",review:true};
  assert.throws(()=>mutate(task));
  const id=mutate({...task,prompt:"Check colors"});
  const [job]=poll();
  const [review]=poll([{id:job.turn.id,result}]);
  assert.equal(review.turn.thread,id);
  assert.equal(review.turn.permissions.files,"read");
  assert.equal(review.history[0].answer,result.answer);
  assert.match(review.turn.prompt,/Independently review/);
  assert.deepEqual(poll([{id:review.turn.id,result}]),[]);
  mutate({...task,prompt:"Check colors"});
  const [failed]=poll();
  assert.deepEqual(poll([{id:failed.turn.id,result:{...result,error:"failed"}}]),[]);
});

test("restored companions keep earned XP, exclude imports and share new milestones",async t=>{
  const {dataDir,send,poll,chat,second,dashboard,rewardCompanion,load}=await fixture(t);
  const {DatabaseSync}=await import("node:sqlite");
  const {seedCompanions}=await import("./resident-companions.mjs");
  const key=dashboard().rows.find(r=>r.thread===chat).partnerId;
  send(chat,second);
  const [job]=poll();
  poll([{id:job.turn.id,result}]);
  const db=new DatabaseSync(join(dataDir,"state.sqlite"));
  const id="a".repeat(64);
  const seeds=[{key,id,turns:24,fast:5,night:4,zone:"UTC",bonuses:[["fix","b".repeat(64)]]}];
  try {
    db.prepare("UPDATE turns SET request='import:qa' WHERE id=?").run(job.turn.id);
    for(let i=0;i<2;i++) seedCompanions(db,dashboard().projects,seeds);
  } finally { db.close(); }
  assert.equal(dashboard().partners.find(p=>p.id===id).turns,24);
  send(chat,second);
  const [next]=poll();
  poll([{id:next.turn.id,result}]);
  rewardCompanion({id,kind:"test",ref:"Check"});
  assert.throws(()=>rewardCompanion({id,kind:"test",ref:" check "}),/Already awarded/);
  const other=(await load()).dashboard();
  assert.equal(other.rows.find(r=>r.thread===chat).partnerId,id);
  const stats=other.partners.find(p=>p.id===id);
  assert.equal(stats.turns,25);
  assert.equal(stats.fast,6);
  assert.deepEqual(stats.bonuses,{test:1,fix:1});
});

test("shared meters follow the worker history budget and keep saved replies",async t=>{
  const {chat,second,agent,send,poll,dashboard,snapshot}=await fixture(t);
  const card=id=>dashboard().rows.find(r=>r.thread===id);
  assert.equal(card(chat).context,100);
  for (let n=1;n<=4;n++) {
    send(chat,second);
    const [job]=poll();
    assert.equal(card(chat).lastRole,"user");
    poll([{id:job.turn.id,result:{...result,answer:"x".repeat(9000)}}]);
    assert.equal(card(chat).context,Math.round(100*(1-n/30)));
    assert.equal(job.history.length,n-1);
    if (n>1) assert.equal(job.history.at(-1).answer.length,9000);
    assert.equal(card(chat).lastMessage.length,140);
    assert.equal(card(chat).lastRole,"assistant");
  }
  assert.equal(card(agent).context,100);
  assert.equal(snapshot(chat,second).turns.length,4);
});

test("only explicitly attached raster images reach the selected Codex turn",async t=>{
  const {agent,chat,second,send,poll,snapshot,dashboard}=await fixture(t);
  const images=["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="];
  assert.throws(()=>send(agent,second,{images}));
  for(const bad of [["file:///tmp/file"],["data:image/png;base64,dGV4dA=="],Array(5).fill(images[0])])
    assert.throws(()=>send(chat,second,{images:bad}));
  send(chat,second,{images});
  const [job]=poll();
  assert.deepEqual(job.turn.images,images);
  poll([{id:job.turn.id,result}]);
  assert.equal(snapshot(chat,second).turns[0].imageCount,1);
  assert(!JSON.stringify([snapshot(chat,second),dashboard()]).includes(images[0]));
  send(chat,second);
  const [next]=poll();
  assert(!JSON.stringify(next).includes(images[0]));
});

test("direct terminal messages obey the host default, project, route and per-message selection",async t=>{
  const {load,agent,chat,second,mutate,poll}=await fixture(t);
  process.env.DECK_SHARED_EDITS="1";
  const shared=await load();
  for(const thread of [agent,chat]) {
    const row=shared.dashboard().rows.find(r=>r.thread===thread && r.project===second);
    const view=shared.snapshot(thread,second);
    const state=selectTask(view,row);
    assert.ok(state.writable);
    assert.throws(()=>selectTask(view,{...row,project:"another"}));
    const operation=message(state,row,"Check the folder",true);
    assert.throws(()=>mutate(operation),/Project access changed/);
    assert.throws(()=>shared.mutate({...operation,expectedRoutes:undefined}),/Project access changed/);
    shared.mutate(operation);
    const [job]=poll();
    assert.equal(job.turn.permissions.files,"write");
    assert.equal(job.agent.folder,second);
    poll([{id:job.turn.id,result}]);
    shared.mutate(message(selectTask(shared.snapshot(thread,second),row),row,"Check again",false));
    const [read]=poll();
    assert.equal(read.turn.permissions.files,"read");
    poll([{id:read.turn.id,result}]);
  }
  assert.equal(clean("\x1b]2;fake\x07"),"]2;fake");
  const project=createProject("New project",[]);
  const newChat={action:"chat",project,provider:"codex",prompt:"Check",useDefaultEdits:true};
  assert.throws(()=>shared.mutate({...newChat,provider:"claude"}),/edit setting/);
  assert.throws(()=>shared.mutate({...newChat,review:true}),/edit setting/);
  shared.mutate(newChat);
  const [job]=poll();
  assert.equal(job.agent.folder,project);
  assert.equal(job.turn.permissions.files,"write");
});

test("Ghostty keeps native and shared task links separate, verifies choices and forgets closed tabs",async t=>{
  const {state}=await fixture(t);
  const cwd="/tmp/project",name="Fix colors";
  const partnerId=createHash("sha256").update("codex\0"+cwd).digest("hex");
  const row={thread:"a".repeat(32),owner:name+" · 01",taskId:randomUUID(),general:1,provider:"codex",partnerId};
  const tabs=[{id:"foreign",name,cwd:"/tmp/other"},{id:"native",name,cwd}];
  const focused=[];
  let n=0;
  const config={origin:"https://deck.test",store:state,roster:async()=>[row]};
  const io={terminals:async()=>tabs,focus:async id=>focused.push(id),launch:async()=>{
    const id="new"+(++n);
    tabs.push({id,cwd:"/tmp",name:"Deck"});
    return id;
  }};
  const open=ghostty.bridge(config,io);
  assert.ok((await open(randomUUID())).error);
  assert.equal((await open(row.taskId)).local,true);
  assert.equal((await open(row.taskId,"shared")).local,false);
  await ghostty.bridge(config,io)(row.taskId);
  await open(row.taskId,"shared");
  assert.deepEqual(focused,["native","native","new1"]);
  tabs.splice(1,1,{id:"a",name,cwd},{id:"b",name,cwd});
  assert.deepEqual((await open(row.taskId)).choices.map(t=>t.id),["a","b"]);
  assert.ok((await open(row.taskId,"foreign")).error);
  await open(row.taskId,"b");
  assert.equal(focused.at(-1),"b");
  row.taskId=randomUUID();
  row.thread=randomUUID();
  await Promise.all([open(row.taskId),open(row.taskId)]);
  assert.equal(n,2);
  assert.equal(focused.at(-1),"new2");
});

test("shared chat retains long user messages and history without per-message cuts",async t=>{
  const {chat,second,send,poll}=await fixture(t);
  const prompt="Explain this. "+"Long text. ".repeat(10000)+"Last detail.";
  assert.throws(()=>send(chat,second,{prompt:"bad\0data"}),/Invalid message/);
  send(chat,second,{prompt});
  const [first]=poll();
  assert.equal(first.turn.prompt,prompt);
  const answer="Long response. ".repeat(3000)+"End.";
  poll([{id:first.turn.id,result:{...result,answer}}]);
  send(chat,second);
  const [next]=poll();
  assert.equal(next.history[0].prompt,prompt);
  assert.equal(next.history[0].answer,answer);
});
