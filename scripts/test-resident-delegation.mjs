import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { restricted } from "./resident-permissions.mjs";
import { forgeBrief } from "./resident-delegation.mjs";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

async function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(),"resident-delegation-"));
  const before = process.env;
  process.env = {DECK_RESIDENTS_DIR:root};
  t.after(()=>{
    process.env = before;
    rmSync(root,{recursive:true,force:true});
  });
  const {snapshot,mutate,runWorker} = await import("./residents.mjs?" + randomUUID());
  const folder = mkdtempSync(path.join(root,"project-"));
  const elsewhere = mkdtempSync(path.join(root,"other-"));
  const base = {name:"Helper",provider:"codex",model:"first",folder,
    instructions:"",memory:"",routine:"",intervalMinutes:0,dailyLimit:null};
  const create = overrides=>mutate({action:"create",profile:{...base,...overrides}});
  const edit = (id,overrides)=>mutate({action:"edit",id,profile:{...base,...overrides}});
  const thread = create({name:"Lead",memory:"confidential notes"});
  const taskId = mutate({action:"newTask",thread,title:"Private review",objective:"Private objective"});
  const brief = (...helpers)=>({
    action:"delegate",thread,taskId,requestId:randomUUID(),prompt:"Review README",
    expectedRoutes:helpers.map(id=>{
      const {provider,model}=snapshot().agents.find(a=>a.id===id);
      return {id,provider,model};
    }),
  });
  const links = (id=thread)=>snapshot(id).delegations;
  const drain = async provider=>{
    const calls=[];
    const stop=new AbortController();
    const work=runWorker(async input=>{
      calls.push(input);
      return provider ? provider(input) : "done";
    },{signal:stop.signal,tickMs:4,availableMemory:()=>8*1024**3});
    try {
      const timeout=AbortSignal.timeout(5000);
      while (snapshot().capacity.queued || snapshot().capacity.running) await sleep(5,undefined,{signal:timeout});
    } finally {
      stop.abort();
      await work;
    }
    return calls;
  };
  return {snapshot,mutate,thread,taskId,links,brief,create,edit,elsewhere,drain};
}

test("a reviewed brief creates independent helper tasks once without forwarding private context or answers",async t=>{
  const {snapshot,mutate,thread,taskId,links,brief,create,drain}=await fixture(t);
  const a=create({memory:"own notes"}), b=create({provider:"claude"});
  mutate({action:"send",thread,taskId,prompt:"Private question",requestId:randomUUID()});
  await drain(()=>"Private answer");
  const sourceTurnId=snapshot(thread).turns[0].id;
  mutate({action:"remember",thread,sourceTurnId,text:"Private fact"});
  const request=brief(a,b);
  assert.equal(mutate(request),thread);
  mutate(request);
  assert.equal(links().length,2);
  assert.equal(snapshot(a).tasks.length,2);
  assert.deepEqual(links(a),[links()[0]]);
  assert.ok(links().every(link=>link.available && link.parentTaskId===taskId && link.status==="queued"));
  assert.throws(()=>mutate({...request,prompt:"different"}),/already used/);
  assert.throws(()=>mutate({...request,expectedRoutes:brief(b,a).expectedRoutes}),/already used/);

  const calls=await drain(({agent,onActivity})=>{
    onActivity("Reading files");
    return "Reply by "+agent.id;
  });
  assert.deepEqual(calls.map(c=>[c.agent.id,c.turn.effort,c.agent.memory]),[[a,"medium","own notes"],[b,"",""]]);
  for (const call of calls) {
    assert.equal(call.turn.prompt,request.prompt);
    assert.deepEqual(call.history,[]);
    assert.deepEqual(call.facts,[]);
    assert.doesNotMatch(JSON.stringify(call),/Private|confidential/);
  }
  assert.ok(links().every(link=>link.status==="completed" && link.activity.includes("Reading files")));
  assert.equal(snapshot(thread).turns.length,1);
  assert.equal(snapshot(thread).tasks[1].latestTurnId,sourceTurnId);
  mutate(request);
  assert.equal(snapshot().capacity.queued,0);
  const initial=links(a)[0];
  mutate({action:"send",thread:a,taskId:initial.childTaskId,prompt:"Follow up",requestId:randomUUID()});
  await drain();
  assert.deepEqual(links(a),[initial]);
});

test("delegations are atomic, limited to one level and capped even when retrying stopped attempts",async t=>{
  const {snapshot,mutate,thread,links,brief,create,edit,elsewhere}=await fixture(t);
  const a=create(), b=create(), c=create(), d=create(), other=create({folder:elsewhere});
  const room=mutate({action:"group",name:"Group",members:[a,b]});
  assert.throws(()=>mutate({...brief(a),thread:room,taskId:snapshot(room).tasks[0].id}),/direct/);
  assert.throws(()=>mutate(brief(thread)),/distinct/);
  assert.throws(()=>mutate(brief(a,a)),/distinct/);
  assert.throws(()=>mutate(brief()),/1–3/);
  assert.throws(()=>mutate(brief(a,b,c,d)),/1–3/);
  assert.throws(()=>mutate(brief(a,other)),/workspace/);
  assert.throws(()=>mutate({...brief(a),prompt:"/status"}),/status/);
  assert.throws(()=>mutate({...brief(a),prompt:"Delete the file"}),/Read-only/);
  const stale=brief(a,b);
  edit(b,{provider:"claude"});
  assert.throws(()=>mutate(stale),/changed/);
  assert.equal(snapshot(a).tasks.length,1);
  assert.deepEqual(links(),[]);
  mutate(brief(a));
  const first=links(a)[0];
  assert.throws(()=>mutate({...brief(b),thread:a,taskId:first.childTaskId}),/again/);
  assert.throws(()=>mutate(brief(a)),/already/);
  assert.throws(()=>edit(thread,{folder:elsewhere}),/pending/);
  mutate({action:"stop",id:first.turnId});
  mutate(brief(b,c,d));
  assert.throws(()=>mutate(brief(a)),/three/);
  assert.throws(()=>mutate({action:"retry",id:first.turnId}),/three/);
  assert.equal(snapshot(a).turns.length,1);
  mutate({action:"stop",id:links(d)[0].turnId});
  mutate({action:"retry",id:first.turnId});
  const retry=links(a)[0];
  assert.notEqual(retry.turnId,first.turnId);
  assert.equal(retry.status,"queued");
  mutate({action:"stop",id:retry.turnId});
  mutate({action:"retry",id:retry.turnId});
  assert.equal(links(a)[0].turnId,snapshot(a).turns[2].id);
  assert.throws(()=>mutate({action:"retry",id:first.turnId}),/three/);
  assert.equal(snapshot().capacity.queued,3);
});

test("links stay in their original workspace and retries require both participants there",async t=>{
  const {mutate,thread,links,brief,create,edit,elsewhere}=await fixture(t);
  const helper=create();
  mutate(brief(helper));
  const initial=links()[0];
  mutate({action:"stop",id:initial.turnId});
  edit(thread,{folder:elsewhere});
  assert.deepEqual(links(),[]);
  assert.equal(links(helper)[0].available,false);
  assert.throws(()=>mutate({action:"retry",id:initial.turnId}),/project/);
  edit(thread,{});
  edit(helper,{folder:elsewhere});
  assert.deepEqual(links(helper),[]);
  assert.equal(links()[0].available,false);
  edit(helper,{});
  assert.equal(links()[0].available,true);
});

test("a mixed helper request cannot bypass CLI only or switch a selected provider",async t=>{
  const {mutate,snapshot,create,brief,links}=await fixture(t);
  const set=cliOnly=>mutate({action:"settings",settings:{...snapshot().settings,cliOnly}});
  set(false);
  const cli=create(), api=create({provider:"compatible"});
  const mixed={...brief(cli,api),prompt:"Compare these two drafts"};
  set(true);
  assert.throws(()=>mutate(mixed),/CLI only/);
  assert.equal(snapshot(cli).tasks.length,1);
  assert.deepEqual(links(),[]);
  set(false);
  mutate(mixed);
  assert.equal(snapshot(api).turns[0].provider,"compatible");
  assert.equal(snapshot(api).turns[0].effort,"");
});

const proposal="Private explanation\n```forge-brief\nReview the queue\n```\nPrivate outro";
test("only a single complete proposal from a direct non-local reply can be reviewed",()=>{
  const turn={answer:proposal,thread:"lead",agent:"lead",source:"user",status:"completed",local:0};
  assert.equal(forgeBrief(turn),"Review the queue");
  for (const override of [{source:"routine"},{status:"running"},{local:1},{agent:"other"},
    {answer:proposal+"\n"+proposal},{answer:"```forge-brief\nunfinished"},{answer:"```forge-brief\n \n```"}]) {
    assert.equal(forgeBrief({...turn,...override}),undefined);
  }
});

async function assignmentFixture(t,write=false) {
  const root=realpathSync(mkdtempSync(path.join(tmpdir(),"forge-review-")));
  const before=process.env;
  t.after(()=>{process.env=before;rmSync(root,{recursive:true,force:true});});
  process.env={HOME:root,CODEX_HOME:root,PATH:root,DECK_RESIDENTS_DIR:path.join(root,"state")};
  writeFileSync(path.join(root,"auth.json"),JSON.stringify({
    auth_mode:"chatgpt",tokens:{access_token:"fake",account_id:"fixture"},
  }));
  const project=path.join(root,"shared"),folder=path.join(root,"primary");
  mkdirSync(project);
  mkdirSync(folder);
  const restart=()=>import("./residents.mjs?"+randomUUID());
  const api=await restart();
  const {snapshot,mutate}=api;
  const base={provider:"codex",model:"fixture",folder,instructions:"",memory:"Private notes",routine:"",intervalMinutes:0};
  const thread=mutate({action:"create",profile:{...base,name:"Commando",instructions:"Private instructions"}});
  const permissions=write?{...restricted,files:"write"}:restricted;
  const profile={...base,name:"Forge",runner:"native",permissions};
  const forge=mutate({action:"create",profile});
  for (const id of [thread,forge]) mutate({action:"addProject",thread:id,folder:project});
  const parent=()=>snapshot(thread,project);
  const child=()=>snapshot(forge,project);
  const taskId=mutate({action:"newTask",thread,project,title:"Private task",objective:"Private objective"});
  const send=()=>mutate({action:"send",thread,taskId,project,prompt:"Private question",requestId:randomUUID()});
  const drain=async(provider=()=>"Done",worker=api)=>{
    const calls=[];
    const stop=new AbortController();
    const work=worker.runWorker(async input=>{
      calls.push(input);
      return provider(input);
    },{signal:stop.signal,tickMs:5,availableMemory:()=>2**32});
    try {
      const timeout=AbortSignal.timeout(5000);
      while (snapshot().capacity.queued || snapshot().capacity.running) await sleep(5,undefined,{signal:timeout});
    } finally { stop.abort(); await work; }
    return calls;
  };
  send();
  const [lead]=await drain(()=>proposal);
  assert.equal(lead.canProposeForge,true);
  const sourceTurnId=parent().tasks[1].latestTurnId;
  mutate({action:"remember",thread,sourceTurnId,project,text:"Private fact"});
  const request={action:"assignForge",thread,taskId,sourceTurnId,project,prompt:"Review the queue tests",
    route:parent().forge,requestId:randomUUID()};
  return {...api,root,folder,project,parent,child,profile,forge,thread,taskId,request,send,restart,drain};
}

test("review creates exactly one native session across restart, with a result tied to its attempt",async t=>{
  const {parent,child,thread,forge,project,request,mutate,snapshot,restart,drain,listSessions}=await assignmentFixture(t);
  assert.equal(parent().tasks[1].forgeBrief,"Review the queue");
  assert.equal(child().turns.length,0);
  assert.equal(request.route.id,forge);
  assert.equal(mutate(request),thread);
  const restarted=await restart();
  assert.equal(restarted.mutate(request),thread);
  assert.throws(()=>mutate({...request,requestId:randomUUID()}),/already reviewed/);
  assert.throws(()=>mutate({...request,prompt:"Changed"}),/already reviewed/);
  assert.equal(snapshot(forge).delegations.length,0);
  assert.equal(snapshot(thread).delegations.length,0);
  const [link]=parent().delegations;
  assert.ok(link.available);
  assert.deepEqual(child().delegations,[link]);
  assert.equal(listSessions().find(s=>s.taskId===link.childTaskId).project,project);
  assert.throws(()=>mutate({action:"delegate",thread:forge,taskId:link.childTaskId,requestId:randomUUID()}));
  const calls=await drain(input=>{
    input.native.open({email:"fake@example.invalid"});
    input.native.bind("fixture-thread","fixture");
    return "Linked evidence";
  },restarted);
  assert.equal(calls.length,1);
  const [call]=calls;
  assert.equal(call.canProposeForge,undefined);
  assert.equal(call.agent.folder,project);
  assert.equal(call.turn.prompt,request.prompt);
  assert.equal(call.turn.runner,"native");
  assert.deepEqual(call.turn.permissions,restricted);
  assert.deepEqual(call.history,[]);
  assert.deepEqual(call.facts,[]);
  assert.doesNotMatch(JSON.stringify(call),/Private|Commando/);
  assert.equal(child().tasks[1].native.state,"ready");
  assert.equal(parent().delegations[0].result,"Linked evidence");
  assert.equal(parent().tasks[1].latestTurnId,request.sourceTurnId);
  mutate(request);
  assert.equal(snapshot().capacity.queued,0);
  mutate({action:"send",thread:forge,taskId:link.childTaskId,project,runner:"native",prompt:"Explain more",requestId:randomUUID()});
  await drain(()=>"Private follow-up");
  assert.equal(parent().delegations[0].result,"Linked evidence");
  assert.equal(parent().delegations[0].turnId,link.turnId);
  assert.equal(parent().turns.length,1);
  mutate({action:"send",thread,project,taskId:request.taskId,prompt:"/status",requestId:randomUUID()});
  const status=parent().turns.at(-1);
  assert.equal(status.local,1);
  assert.ok(status.answer.includes("Forge assignment · completed · "+link.turnId));
  assert.doesNotMatch(status.answer,/Linked evidence|Private follow-up/);
  assert.equal(parent().capacity.queued,0);
});

test("stale or mismatched review, runtime drift and ambiguous recipients fail without fallback",async t=>{
  const {request,send,mutate,drain,parent,child,folder,project,forge,profile}=await assignmentFixture(t);
  for (const override of [{project:folder},{sourceTurnId:randomUUID()},{prompt:"/status"},{prompt:"Delete the file"},
    {route:null},{route:{...request.route,model:"other"}},{route:{...request.route,writeGrant:"parent"}},
    {route:{...request.route,runner:"exec"}},{controlRevision:1}]) assert.throws(()=>mutate({...request,...override}));
  send();
  assert.throws(()=>mutate(request),/latest/);
  await drain(()=>proposal);
  assert.throws(()=>mutate(request),/latest/);
  const fresh={...request,sourceTurnId:parent().tasks[1].latestTurnId};
  const other=mutate({action:"create",profile:{...profile,folder:project}});
  assert.equal(parent().forge,null);
  assert.throws(()=>mutate(fresh),/Review Forge/);
  mutate({action:"edit",id:other,profile:{...profile,folder:project,name:"Other"},expectedRoute:{...profile,folder:project}});
  mutate({action:"edit",id:forge,profile:{...profile,runner:"exec"},expectedRoute:profile});
  assert.throws(()=>mutate(fresh),/Review Forge/);
  assert.equal(child().tasks.length,1);
  assert.equal(parent().delegations.length,0);
});

test("stops, retries and revocation on either side preserve a single assignment",async t=>{
  const {request,mutate,parent,child,project,forge,thread,drain}=await assignmentFixture(t);
  mutate(request);
  const first=parent().delegations[0];
  mutate({action:"stop",id:first.turnId});
  mutate(request);
  assert.equal(parent().delegations[0].status,"stopped");
  const retry=id=>mutate({action:"retry",id,project,runner:"native",permissions:restricted});
  retry(first.turnId);
  retry(first.turnId);
  assert.equal(child().turns.length,2);
  const second=parent().delegations[0];
  assert.notEqual(second.turnId,first.turnId);
  await drain(()=>{
    mutate({action:"stop",id:second.turnId});
    return "Discard me";
  });
  assert.equal(parent().delegations[0].status,"stopped");
  assert.equal(parent().delegations[0].result,undefined);
  assert.throws(()=>retry(first.turnId),/latest/);
  retry(second.turnId);
  mutate({action:"revokeProject",thread,folder:project});
  assert.equal(child().delegations[0].status,"stopped");
  assert.equal(child().delegations[0].available,false);
  assert.throws(()=>retry(child().delegations[0].turnId),/revoked/);
  mutate({action:"addProject",thread,folder:project});
  retry(child().delegations[0].turnId);
  mutate({action:"revokeProject",thread:forge,folder:project});
  assert.equal(parent().delegations[0].status,"stopped");
  assert.equal(parent().delegations[0].available,false);
  assert.equal((await drain()).length,0);
});

test("an interrupted assignment stays failed after restart until explicit retry",async t=>{
  const {request,mutate,parent,restart,drain,dataDir}=await assignmentFixture(t);
  mutate(request);
  const {turnId}=parent().delegations[0];
  const db=new DatabaseSync(path.join(dataDir,"state.sqlite"));
  try {
    db.prepare("UPDATE turns SET status='running' WHERE id=?").run(turnId);
  } finally { db.close(); }
  const restarted=await restart();
  assert.equal((await drain(undefined,restarted)).length,0);
  assert.equal(parent().delegations[0].status,"failed");
  restarted.mutate(request);
  assert.equal(parent().delegations[0].turnId,turnId);
  assert.equal(parent().capacity.queued,0);
});

test("whole-project writes, another project’s Folder only and replacement grants cannot authorize Forge",async t=>{
  const {root,request,project,folder,profile,forge,mutate,snapshot,parent,child,drain}=await assignmentFixture(t,true);
  // Stand in only for repository identity. No Git mutation or provider runs.
  for (const dir of [project,folder]) mkdirSync(path.join(dir,".git"));
  writeFileSync(path.join(root,"git"),`#!/bin/sh
case "$*" in
  *rev-parse*) printf '%s\\n' "$PWD" ".git" "$PWD/.git" "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" "refs/heads/main" ;;
  *config*) exit 0 ;;
  *) exit 1 ;;
esac
`,{mode:0o700});
  const grant=dir=>{
    const taskId=snapshot(forge,dir).tasks[0].id;
    const prompt="Review the code";
    mutate({action:"send",thread:forge,project:dir,taskId,runner:"native",permissions:profile.permissions,
      requestId:randomUUID(),prompt,writeApproval:{taskId,cwd:dir,prompt,remember:true}});
    const state=snapshot(forge,dir);
    mutate({action:"stop",id:state.turns.at(-1).id});
    return state.writeGrant;
  };
  const limit=(project,writeGrant)=>mutate({action:"limitFolder",thread:forge,project,writeGrant});
  assert.equal(request.route,null);
  const other=grant(folder);
  limit(folder,other);
  const writeGrant=grant(project);
  assert.equal(parent().forge,null);
  assert.throws(()=>mutate(request),/Review Forge/);
  limit(project,writeGrant);
  const route=parent().forge;
  assert.equal(route.writeGrant,writeGrant);
  assert.throws(()=>mutate({...request,route:{...route,writeGrant:other}}),/Review Forge/);
  assert.throws(()=>mutate({...request,route,prompt:"Push to main"}),/separate approval/);
  assert.equal(child().tasks.length,1);
  mutate({...request,route,prompt:"Implement queue checks"});
  const {turnId}=parent().delegations[0];
  assert.equal(child().turns.at(-1).permissions.files,"write");
  mutate({action:"revokeWrite",thread:forge,project,writeGrant});
  assert.equal(parent().delegations[0].status,"stopped");
  const replacement=grant(project);
  limit(project,replacement);
  assert.throws(()=>mutate({action:"retry",id:turnId,project,runner:"native",permissions:profile.permissions,
    writeGrant:replacement}),/original Folder only/);
  assert.equal((await drain()).length,0);
});

test("queued assignment fails closed on worker-side route drift and cannot gain access on retry",async t=>{
  const {request,mutate,parent,child,forge,dataDir,drain,project}=await assignmentFixture(t);
  mutate(request);
  const db=new DatabaseSync(path.join(dataDir,"state.sqlite"));
  try {
    db.prepare("UPDATE agents SET profile=json_set(profile,'$.runner','exec') WHERE id=?").run(forge);
  } finally { db.close(); }
  assert.equal((await drain()).length,0);
  assert.equal(parent().delegations[0].status,"failed");
  assert.match(child().turns[0].error,/reviewed local Native/);
  assert.throws(()=>mutate({action:"retry",id:child().turns[0].id,project,permissions:restricted,runner:"exec"}),/Native/);
  assert.equal(child().turns.length,1);
});

test("review on a primary project respects control and does not allow a nested helper",async t=>{
  const {mutate,thread,forge,folder,snapshot,drain,request}=await assignmentFixture(t);
  const target={thread,project:folder,taskId:snapshot(thread).tasks[0].id};
  mutate({...target,action:"send",prompt:"Propose a review",requestId:randomUUID()});
  await drain(()=>proposal);
  const state=snapshot(thread);
  const assignment={...request,...target,route:state.forge,sourceTurnId:state.tasks[0].latestTurnId};
  const controller=randomUUID();
  mutate({...target,action:"intervene",controller,controlRevision:0});
  assert.throws(()=>mutate(assignment),/changed/);
  assert.throws(()=>mutate({...assignment,controlRevision:1,controller:randomUUID()}),/control/);
  mutate({...assignment,controlRevision:1,controller});
  const link=snapshot(thread).delegations[0];
  assert.equal(link.childThread,forge);
  assert.throws(()=>mutate({action:"delegate",thread:forge,taskId:link.childTaskId,prompt:"Review",
    expectedRoutes:[{id:thread,provider:"codex",model:"fixture"}],requestId:randomUUID()}),/again/);
  assert.equal(snapshot(forge).turns[0].controllerRevision,null);
});
