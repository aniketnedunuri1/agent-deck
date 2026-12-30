import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { restricted } from "./resident-permissions.mjs";
import { teamRequest } from "./resident-routing.mjs";
import { proposal as leadProposal } from "./resident-plans.mjs";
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
  const {snapshot,mutate,runWorker,dataDir,needsWorker,listSessions} = await import("./residents.mjs?" + randomUUID());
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
  return {snapshot,mutate,runWorker,dataDir,needsWorker,listSessions,thread,taskId,links,brief,create,edit,elsewhere,drain};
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
  const {root,dataDir,request,project,folder,profile,forge,mutate,snapshot,parent,child,drain}=await assignmentFixture(t,true);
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
  assert.equal(parent().forge.writeGrant,writeGrant);
  // Simulate a legacy project grant that still permits host review.
  const db=new DatabaseSync(path.join(dataDir,"state.sqlite"));
  try { db.prepare("DELETE FROM folder_limits WHERE grantId=?").run(writeGrant); }
  finally { db.close(); }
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

const planBlock=steps=>"\x60\x60\x60lead-plan\n"+JSON.stringify({goal:"Audit",budget:steps.length,steps})+"\n\x60\x60\x60";
const specialists=["Scout","Analyst","Auditor"].map((helper,i)=>({helper,brief:"Review item "+i,after:i===2?[1,2]:[]}));

test("only complete, acyclic, bounded proposals from completed direct answers are reviewable",()=>{
  const turn={agent:"a",thread:"a",status:"completed",source:"user",answer:planBlock(specialists)};
  assert.equal(leadProposal(turn).budget,3);
  for (const answer of [turn.answer+"\n"+turn.answer,turn.answer.slice(0,-1),planBlock([]),
    planBlock([...specialists,specialists[0]]),planBlock([specialists[2]]),planBlock([specialists[0],specialists[0]]),
    turn.answer.replace('"budget":3','"budget":1')]) assert.equal(leadProposal({...turn,answer}),undefined);
  for (const override of [{local:1},{source:"routine"},{thread:"group"},{status:"running"}])
    assert.equal(leadProposal({...turn,...override}),undefined);
});

async function planned(t,steps=specialists) {
  const api=await fixture(t);
  const {snapshot,mutate,thread,taskId,create,drain}=api;
  const ids=steps.map(({helper})=>create({name:helper,memory:"private specialist note",instructions:"Inspect only"}));
  const parent=()=>snapshot(thread).tasks.find(task=>task.id===taskId);
  const project=snapshot(thread).project;
  mutate({action:"send",thread,taskId,prompt:teamRequest+" Private lead question",requestId:randomUUID()});
  const [lead]=await drain(()=>planBlock(steps));
  assert.equal(lead.canProposePlan,true);
  const {proposal,latestTurnId:source}=parent();
  const plan={...proposal,steps:proposal.steps.map(s=>({...s,effort:"medium"}))};
  const base={action:"coordinate",thread,taskId,project,source};
  const approval={...base,decision:"approve",request:randomUUID(),plan};
  const decide=(decision,patch={})=>mutate({...base,revision:parent().plan.revision,decision,...patch});
  return {...api,parent,approval,decide,ids};
}

test("a lead session stays active until its approved specialists finish",async t=>{
  const {approval,mutate,listSessions,taskId,decide,drain}=await planned(t);
  const status=()=>listSessions().find(row=>row.taskId===taskId).status;
  assert.equal(status(),"completed");
  mutate(approval);
  assert.equal(status(),"queued");
  decide("pause");
  assert.equal(status(),"paused");
  decide("resume");
  const observed=[];
  await drain(()=>{observed.push(status());return "Reviewed";});
  assert.deepEqual(observed,["running","running","running"]);
  assert.equal(status(),"completed");
});

test("atomic review pins runtime, isolates parallel calls, gates dependencies and links reviewed evidence once",async t=>{
  const {approval,mutate,drain,parent,links,decide,snapshot,thread,taskId}=await planned(t);
  const {plan}=approval;
  assert.equal(links().length,0);
  for (const stale of [{budget:1},{steps:plan.steps.map(s=>({...s,effort:"high"}))},
    {steps:plan.steps.map(s=>({...s,route:{...s.route,model:"other"}}))}])
    assert.throws(()=>mutate({...approval,plan:{...plan,...stale}}),/changed/);
  assert.throws(()=>mutate({...approval,source:randomUUID()}),/latest/);
  plan.steps[2].brief="Delete the file";
  assert.throws(()=>mutate(approval),/Read-only/);
  assert.equal(links().length,0);
  plan.steps[2].brief="Review edited brief";
  mutate(approval);
  mutate(approval);
  assert.equal(links().length,3);
  assert.throws(()=>mutate({...approval,request:randomUUID()}),/already/);
  assert.equal(parent().plan.remaining,3);
  let running=0,peak=0,finished=0;
  const calls=await drain(async input=>{
    peak=Math.max(peak,++running);
    if (input.agent.name==="Auditor" && finished!==2) throw Error("Early");
    await sleep(25);
    running--;finished++;
    return "Finding "+input.agent.name;
  });
  assert.equal(peak,2);
  assert.deepEqual(calls.map(c=>c.turn.prompt),plan.steps.map(s=>s.brief));
  for (const call of calls) {
    assert.deepEqual(call.turn.permissions,restricted);
    assert.equal(call.turn.runner,"exec");
    assert.equal(call.agent.folder,approval.project);
    assert.equal(call.agent.memory,"");
    assert.deepEqual(call.history,[]);
    assert.deepEqual(call.facts,[]);
    // Match the fixture's actual secrets and sibling replies. macOS paths can start with /private/.
    assert.doesNotMatch(JSON.stringify(call),/Private review|Private objective|Private lead question|private specialist note|confidential notes|Finding (Scout|Analyst|Auditor)/i);
  }
  assert.equal(parent().plan.state,"completed");
  assert.equal(parent().plan.remaining,0);
  assert.equal(parent().evidence,"");
  const staleRevision=parent().revision;
  mutate({...parent(),action:"checkpoint",evidence:"Existing evidence"});
  const checkpointRevision=parent().revision;
  const summary="Reviewed findings";
  assert.throws(()=>decide("save",{summary,checkpointRevision:staleRevision}),/changed/);
  decide("save",{summary,checkpointRevision});
  assert.throws(()=>decide("save",{summary,checkpointRevision}),/settled/);
  assert.match(parent().evidence,/Existing evidence\nReviewed findings/);
  for (const link of links()) assert.ok(parent().evidence.includes(link.turnId));
  mutate({action:"send",thread,taskId,prompt:"/status",requestId:randomUUID()});
  assert.match(snapshot(thread).turns.at(-1).answer,/Plan · saved/);
  mutate(approval);
  assert.equal(snapshot().capacity.queued,0);
});

test("pause survives restart, stale controls fail and cancellation stops unclaimed work",async t=>{
  const {approval,mutate,parent,decide,needsWorker,links}=await planned(t);
  mutate(approval);
  decide("pause");
  assert.equal(needsWorker(),false);
  const restarted=await import("./residents.mjs?"+randomUUID());
  assert.equal(restarted.needsWorker(),false);
  assert.throws(()=>decide("resume",{revision:0}),/changed/);
  decide("resume");
  assert.equal(needsWorker(),true);
  decide("cancel");
  assert.equal(parent().plan.state,"cancelled");
  assert.equal(parent().plan.remaining,3);
  assert.ok(links().every(l=>l.status==="stopped"));
  assert.throws(()=>mutate({action:"retry",id:links()[0].turnId}),/cannot be retried/);
  assert.equal(needsWorker(),false);
});

test("interrupted claim spends one run, stops all descendants and never replays",async t=>{
  const chain=specialists.map((s,i)=>({...s,after:i?[i]:[]}));
  const {approval,mutate,drain,parent,dataDir,links}=await planned(t,chain);
  mutate(approval);
  const db=new DatabaseSync(path.join(dataDir,"state.sqlite"));
  db.prepare("UPDATE turns SET status='running',dispatchOrder=rowid WHERE id=?").run(links()[0].turnId);
  db.close();
  assert.deepEqual(await drain(),[]);
  assert.deepEqual(links().map(l=>l.status),["failed","stopped","stopped"]);
  assert.equal(parent().plan.remaining,2);
  assert.equal(parent().plan.state,"incomplete");
  assert.throws(()=>mutate({action:"retry",id:links()[0].turnId}),/cannot be retried/);
});

test("provider failure blocks only downstream calls and preserves partial evidence",async t=>{
  const {approval,mutate,drain,parent,decide}=await planned(t);
  mutate(approval);
  const calls=await drain(({agent})=>{
    if (agent.name==="Scout") throw Error("Quota exhausted");
    return "Independent finding";
  });
  assert.equal(calls.length,2);
  assert.deepEqual(parent().plan.steps.map(s=>s.status),["failed","completed","stopped"]);
  decide("save",{summary:"Independent finding",checkpointRevision:parent().revision});
  assert.match(parent().evidence,/Analyst/);
  assert.doesNotMatch(parent().evidence,/Scout|Auditor/);
});

test("plan hold excludes dependents from FIFO and does not block unrelated work",async t=>{
  const {approval,thread,taskId,ids,mutate,runWorker,snapshot,parent,decide,needsWorker,drain}=await planned(t);
  mutate(approval);
  const target={thread,taskId,project:approval.project,controller:randomUUID()};
  mutate({...target,action:"intervene",controlRevision:0});
  assert.equal(needsWorker(),false);
  assert.throws(()=>decide("pause"),/changed/);
  mutate({...target,action:"returnControl",controlRevision:1});
  assert.equal(needsWorker(),true);
  decide("pause",{controlRevision:2});
  const child=parent().plan.steps[0];
  assert.throws(()=>mutate({action:"send",thread:ids[0],taskId:child.taskId,prompt:"Bypass",requestId:randomUUID()}),/approved run/);
  mutate({action:"send",thread:ids[0],prompt:"Independent chat",requestId:randomUUID()});
  const stop=new AbortController(),calls=[];
  const worker=runWorker(async input=>{calls.push(input);return "Done";},
    {signal:stop.signal,tickMs:5,availableMemory:()=>2**32});
  try {
    const signal=AbortSignal.timeout(3000);
    while (!calls.length || snapshot().capacity.running) await sleep(5,undefined,{signal});
  } finally { stop.abort();await worker; }
  assert.deepEqual(calls.map(c=>c.turn.prompt),["Independent chat"]);
  assert.equal(parent().plan.remaining,3);
  decide("resume",{controlRevision:2});
  assert.equal((await drain()).length,3);
});

test("cancel interrupts active work under host capacity without launching the queue",async t=>{
  const {approval,mutate,parent,decide,snapshot,drain}=await planned(t);
  mutate({action:"settings",settings:{...snapshot().settings,maxConcurrent:1}});
  mutate(approval);
  const calls=await drain(async ({signal})=>{
    decide("cancel");
    await sleep(2000,undefined,{signal});
    return "Too late";
  });
  assert.equal(calls.length,1);
  assert.ok(calls[0].signal.aborted);
  assert.equal(parent().plan.remaining,2);
  assert.ok(parent().plan.steps.every(s=>s.status==="stopped" && !s.excerpt));
  assert.throws(()=>decide("resume"),/settled/);
});

test("a changed specialist fails before dispatch and cannot gain personal permissions",async t=>{
  const {approval,mutate,parent,edit,ids,drain}=await planned(t);
  mutate(approval);
  edit(ids[0],{name:"Scout",instructions:"Changed"});
  edit(ids[1],{name:"Analyst",instructions:"Inspect only",runner:"native",permissions:{...restricted,files:"write",config:"personal"}});
  const calls=await drain();
  assert.equal(calls.length,1);
  assert.equal(calls[0].agent.id,ids[1]);
  assert.deepEqual(calls[0].turn.permissions,restricted);
  assert.equal(calls[0].turn.runner,"exec");
  assert.equal(parent().plan.remaining,2);
  assert.deepEqual(parent().plan.steps.map(s=>s.status),["failed","completed","stopped"]);
});

for (const side of ["lead","helper"]) test("secondary project revocation stops approved work on the "+side,async t=>{
  const {mutate,thread,elsewhere,create,drain,snapshot}=await fixture(t);
  const helper=create({name:"Scout"});
  for (const id of [thread,helper]) mutate({action:"addProject",thread:id,folder:elsewhere});
  const project=realpathSync(elsewhere);
  const taskId=mutate({action:"newTask",thread,project,title:"Secondary"});
  mutate({action:"send",thread,taskId,project,prompt:teamRequest+" Audit",requestId:randomUUID()});
  await drain(()=>planBlock(specialists.slice(0,1)));
  const parent=()=>snapshot(thread,project).tasks.find(t=>t.id===taskId);
  const plan=parent().proposal;
  plan.steps[0].effort="medium";
  const approve={action:"coordinate",decision:"approve",plan,thread,project,taskId,source:parent().latestTurnId,request:randomUUID()};
  assert.throws(()=>mutate({...approve,project:snapshot(thread).project}),/project/);
  mutate(approve);
  assert.ok(snapshot(helper,project).delegations[0].available);
  assert.equal(snapshot(helper).delegations.length,0);
  mutate({action:"revokeProject",thread:side==="lead"?thread:helper,folder:project});
  assert.deepEqual(await drain(),[]);
  if (side==="lead") {
    assert.equal(parent(),undefined);
    assert.equal(snapshot(helper,project).delegations[0].available,false);
  } else {
    assert.equal(parent().plan.steps[0].available,false);
    assert.equal(parent().plan.state,"incomplete");
  }
});

// Exercise the actual review and progress views against worker snapshots.
// Render the dialog body directly because Radix portals need a browser.
test("plan review renders exact inputs, progress, reply links and the local checkpoint draft",async t=>{
  const {registerHooks}=await import("node:module");
  const {readFileSync}=await import("node:fs");
  const {default:ts}=await import("typescript");
  const {renderToStaticMarkup}=await import("react-dom/server");
  const hooks=registerHooks({
    resolve(name,context,next) {
      if (name.startsWith("@/components/")) return next(new URL("../src/"+name.slice(2)+".tsx",import.meta.url).href,context);
      if (name.startsWith("@/lib/")) return next(new URL("../src/"+name.slice(2)+(name.endsWith(".json")?"":".ts"),import.meta.url).href,context);
      if (context.parentURL?.endsWith(".tsx") && name.startsWith("./") && !path.extname(name)) return next(name+".tsx",context);
      return next(name,context);
    },
    load(url,context,next) {
      if (url.endsWith(".css")) return {shortCircuit:true,format:"module",source:""};
      if (url.endsWith("/companions.json")) return {shortCircuit:true,format:"module",source:"export default "+readFileSync(new URL(url),"utf8")};
      if (!url.endsWith(".tsx")) return next(url,context);
      const {outputText}=ts.transpileModule(readFileSync(new URL(url),"utf8"),{
        compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022},
      });
      return {shortCircuit:true,format:"module",source:outputText};
    },
  });
  const {PlanReview}=await import("../src/components/resident-plan.tsx").finally(()=>hooks.deregister());
  const {approval,mutate,snapshot,parent,thread,drain}=await planned(t);
  const render=()=>{
    const tree=PlanReview({task:parent(),data:snapshot(thread),busy:false});
    return renderToStaticMarkup(tree.props.children[1].props.children[1]);
  };
  const review=render();
  for (const s of specialists) assert.ok(review.includes(s.brief));
  assert.match(review,/Approve 3 runs/);
  assert.match(review,/After 1 \+ 2/);
  assert.match(review,/Inspect only/);
  assert.match(review,/medium effort/);
  assert.doesNotMatch(review,/private specialist note|confidential notes/i);
  mutate(approval);
  assert.match(render(),/Cancel plan/);
  assert.match(render(),/Auditor · waiting/);
  await drain(({agent})=>"Result from "+agent.name);
  const finished=render();
  assert.match(finished,/3 of 3 runs used/);
  assert.equal(finished.match(/Open full reply/g).length,3);
  assert.match(finished,/Add to checkpoint/);
  assert.match(finished,/Scout — Result from Scout/);
});

test("simulated CLI sees the lead format and only the approved specialist input",async t=>{
  const {snapshot,mutate,thread,taskId,create,edit,drain,dataDir}=await fixture(t);
  Object.assign(process.env,{HOME:dataDir,TMPDIR:dataDir,PATH:dataDir,CODEX_HOME:dataDir});
  const {runTurn}=await import("./resident-provider.mjs");
  const result=planBlock(specialists.slice(0,1));
  writeFileSync(path.join(dataDir,"claude"),`#!${process.execPath}
    const input=require("node:fs").readFileSync(0,"utf8");
    const args=process.argv;
    if (!args.includes("Read,Glob,Grep") || !args.includes("--no-session-persistence") || !args.includes("--restricted")) process.exit(1);
    const result=input.includes("one fenced lead-plan block") ? ${JSON.stringify(result)} : input;
    console.log(JSON.stringify({type:"result",result}));
  `,{mode:0o700});
  edit(thread,{name:"Commando",provider:"claude",instructions:"Lead only",memory:"Confidential"});
  create({name:"Scout",provider:"claude",instructions:"Specialist role",memory:"Personal note"});
  mutate({action:"send",thread,taskId,prompt:teamRequest+" Sensitive question",requestId:randomUUID()});
  await drain(runTurn);
  const parent=()=>snapshot(thread).tasks.find(t=>t.id===taskId);
  const plan=parent().proposal;
  assert.ok(plan,snapshot(thread).turns[0].error);
  plan.steps[0].effort="";
  plan.steps[0].brief="Inspect rollout risks";
  mutate({action:"coordinate",decision:"approve",thread,taskId,project:snapshot(thread).project,
    request:randomUUID(),source:parent().latestTurnId,plan});
  const calls=await drain(runTurn);
  assert.equal(calls.length,1);
  const turn=snapshot(calls[0].turn.thread).turns[0];
  assert.equal(turn.status,"completed",turn.error);
  assert.match(turn.answer,/Specialist role/);
  assert.ok(turn.answer.endsWith("user: Inspect rollout risks"));
  assert.doesNotMatch(turn.answer,/Confidential|Personal note|Sensitive question|Lead only|lead-plan|Review item|Task checkpoint/);
});

test("reviewed local Forge receives only explicitly shared lead facts",async t=>{
  const {request,mutate,thread,project,forge,drain}=await assignmentFixture(t);
  const text="Run the queue tests first";
  const id=mutate({action:"remember",thread,project,sourceTurnId:request.sourceTurnId,text});
  mutate({action:"shareMemory",thread,project,id,revision:0,audience:forge});
  mutate(request);
  const [call]=await drain();
  assert.deepEqual(call.facts,[{id,thread:forge,sourceTurnId:"shared-"+id,text}]);
});
