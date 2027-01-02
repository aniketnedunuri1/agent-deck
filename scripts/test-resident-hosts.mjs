import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const result={answer:"Synthetic reply",error:"",durationMs:1,inputTokens:null,outputTokens:null};
const report=({turn},extra={})=>({id:turn.id,attempt:turn.attempt,activity:"Testing",...extra});
const load=()=>import("./residents.mjs?"+randomUUID());
async function setup(t,reverse=false,edits=false) {
  const home=realpathSync(mkdtempSync(join(tmpdir(),"deck-hosts-")));
  const before=process.env;
  t.after(()=>{process.env=before;rmSync(home,{recursive:true,force:true});});
  function dir(name) {const d=join(home,name); mkdirSync(d); return d;}
  const project=dir("sample"),projectsRoot=dir("catalog");
  process.env={HOME:home,DECK_WORKSPACE:project,DECK_PROJECTS_DIR:projectsRoot,
    DECK_RESIDENTS_DIR:dir("state"),DECK_OUTBOUND_WORKER:"1",DECK_MANAGED_WORKER:"1",DECK_HOST_ROUTING:"1",DECK_SHARED_EDITS:edits?"1":"0"};
  const api=await load();
  const projectId=api.dashboard().projects[0].projectId;
  const paired=api.enrollMac([projectId]);
  const chat=api.mutate({action:"chat",project,provider:"codex",execution:reverse?"cloud":"local"});
  const agent=api.mutate({action:"create",execution:reverse?"local":"cloud",profile:{
    name:"Agent",folder:project,provider:"codex",model:"",memory:"",instructions:"",routine:"",intervalMinutes:0}});
  const read=thread=>api.snapshot(thread,project);
  const send=(thread,requestId=randomUUID(),extra={})=>api.mutate({action:"send",thread,project,
    taskId:read(thread).tasks[0].id,prompt:"Inspect",requestId,...extra});
  let now=Date.now();
  const worker=(mac=false)=>{
    const owner=randomUUID();
    let sequence=0;
    return (jobs=[],extra={})=>{
      const poll={owner,sequence:++sequence,availableMemory:2**33,jobs,protocol:2,capabilities:[{projectId,provider:"codex",files:"write"}],...extra};
      now+=1100;
      return mac ? api.exchangeMac(poll,mac.token,now) : api.exchangeWorker({...poll,workspace:project,projectsRoot},now);
    };
  };
  return {api,paired,projectId,local:reverse?agent:chat,cloud:reverse?chat:agent,read,send,worker,project,advance:ms=>now+=ms};
}

for (const reverse of [false,true]) test("Mac offline with "+(reverse?"persistent agent":"regular chat")+" assigned locally",async t=>{
  const {paired,local,cloud,read,send,worker}=await setup(t,reverse);
  const key=randomUUID();
  send(local,key);send(local,key);send(cloud);
  const remote=worker();
  const {work}=remote();
  assert.deepEqual(work.map(w=>w.turn.agent),[cloud]);
  remote([report(work[0],{result})]);
  assert.equal(read(local).turns.length,1);
  assert.equal(read(local).turns[0].status,"queued");
  assert.equal(read(cloud).turns[0].answer,result.answer);
  const mac=worker(paired);
  const [job]=mac().work;
  assert.equal(job.turn.agent,local);
  const phone=await load();
  phone.mutate({action:"stop",id:job.turn.id});
  assert.deepEqual(mac([report(job)]).cancel,[job.turn.id]);
  mac([report(job,{result})]);
  assert.equal(read(local).turns[0].status,"stopped");
});

test("capabilities, device revocation, restart and stale attempts fence both directions",async t=>{
  const {api,paired,local,cloud,read,send,worker,advance,projectId}=await setup(t);
  assert.throws(()=>send(local,randomUUID(),{command:"pwd"}));
  assert.throws(()=>send(local,randomUUID(),{routeRevision:0}));
  send(local);
  const mac=worker(paired);
  assert.equal(worker({token:randomUUID()})(),undefined);
  assert.deepEqual(mac([],{capabilities:[{projectId,provider:"claude",files:"read"}]}).work,[]);
  const [job]=mac().work;
  assert.equal(job.agent.folder,undefined);
  assert.equal(job.turn.projectId,projectId);
  assert.throws(()=>mac([report(job,{result,attempt:randomUUID()})]),/Stale/);
  const remote=worker();
  send(cloud);
  const [other]=remote().work;
  assert.equal(read(local).turns[0].status,"running");
  mac([report(job)]);
  assert.equal((await load()).snapshot(local).turns[0].activity,"Testing");
  remote([report(other,{result})]);
  advance(21000);
  assert.equal(mac([report(job,{result})]),undefined);
  const replacement=worker(paired);
  assert.deepEqual(replacement().work,[]);
  assert.equal(read(local).turns[0].status,"failed");
  send(local);
  const [next]=replacement().work;
  assert.equal(mac([report(job,{result})]),undefined);
  replacement([report(next,{result})]);
  assert.deepEqual(read(local).turns.map(turn=>turn.answer),["",result.answer]);
  api.revokeMac(paired.device);
  assert.equal(replacement(),undefined);
  assert.throws(()=>send(local),/access/);
  assert.ok(!JSON.stringify(read(local)).includes(paired.token));
});

test("an uncertain writer holds the project across leases until operator reconciliation",async t=>{
  const {api,paired,local,cloud,read,send,worker,advance,project}=await setup(t);
  const taskId=read(local).tasks[0].id;
  send(local,randomUUID(),{permissions:{config:"isolated",mcp:"restricted",servers:[],files:"write"},
    writeApproval:{taskId,cwd:project,prompt:"Inspect"}});
  const mac=worker(paired);
  const [job]=mac().work;
  send(cloud);
  const remote=worker();
  assert.deepEqual(remote().work,[]);
  advance(22000);
  const replacement=worker();
  assert.deepEqual(replacement().work,[]);
  assert.equal(mac([report(job,{result})]),undefined);
  const restarted=await load();
  assert.throws(()=>send(cloud),/Reconcile/);
  assert.throws(()=>api.reconcileWrite(job.turn.id,randomUUID()));
  restarted.reconcileWrite(job.turn.id,job.turn.attempt);
  assert.equal(replacement().work[0].turn.agent,cloud);
});

test("rollback drains without redirecting queued jobs, preserving cloud history and offline cancellation",async t=>{
  const {paired,local,cloud,send,worker,read}=await setup(t);
  send(local);send(cloud);
  const remote=worker(),mac=worker(paired);
  process.env.DECK_DRAIN="1";
  assert.deepEqual(mac().work,[]);
  assert.deepEqual(remote().work,[]);
  delete process.env.DECK_DRAIN;
  delete process.env.DECK_HOST_ROUTING;
  const previous=await load();
  assert.equal(mac(),undefined);
  const [job]=remote([],{protocol:1}).work;
  assert.equal(job.turn.agent,cloud);
  remote([report(job,{result})],{protocol:1});
  previous.mutate({action:"stop",id:read(local).turns[0].id});
  process.env.DECK_HOST_ROUTING="1";
  assert.deepEqual(mac().work,[]);
  assert.equal(read(local).turns[0].status,"stopped");
  assert.equal(read(cloud).turns[0].answer,result.answer);
});

test("the Mac endpoint requires both private proxy identity and an enrolled credential",async t=>{
  const {api,paired}=await setup(t);
  const {macRequest}=await import("./resident-broker.mjs");
  Object.assign(process.env,{DECK_HOST:"test.ts.net",DECK_LOGIN:"fixture"});
  const poll=(headers={},extra={})=>{
    const body=JSON.stringify({protocol:2,sequence:1,owner:randomUUID(),jobs:[],capabilities:[],availableMemory:10,...extra});
    return macRequest(new Request("https://test.ts.net/api/residents/mac",{method:"POST",body,
      headers:{authorization:"Bearer "+paired.token,"tailscale-user-login":"fixture","content-length":String(body.length),...headers}}),api.exchangeMac);
  };
  for (const headers of [{origin:"https://test.ts.net"},{"tailscale-user-login":"unknown"},{authorization:""}])
    assert.equal((await poll(headers)).status,403);
  assert.equal((await poll({},{workspace:"/tmp"})).status,400);
  assert.equal((await poll()).status,200);
  api.revokeMac(paired.device);
  assert.equal((await poll()).status,409);
});

test("repeated creation is atomic and a legacy binary cannot start a Mac turn",async t=>{
  const {DatabaseSync}=await import("node:sqlite");
  const {api,project,read}=await setup(t);
  const body={action:"chat",execution:"local",provider:"codex",prompt:"Review",project,requestId:randomUUID()};
  const thread=api.mutate(body);
  assert.equal((await load()).mutate(body),thread);
  assert.throws(()=>api.mutate({...body,execution:"cloud"}));
  const db=new DatabaseSync(join(api.dataDir,"state.sqlite"));
  try {
    assert.throws(()=>db.prepare("UPDATE turns SET status='running' WHERE thread=?").run(thread),/routed worker/);
    assert.equal(read(thread).turns.length,1);
  } finally { db.close(); }
});

test("Mac and terminal share one managed conversation without sending a folder or provider token",async t=>{
  const {grantMac,runMac}=await import("./resident-mac.mjs");
  const {selectTask,message}=await import("./deck-terminal.mjs");
  const {writeFileSync}=await import("node:fs");
  const {paired,projectId,api,read,local,send,project}=await setup(t);
  const root=process.env.HOME;
  const file=join(root,"config"),tokenFile=join(root,"credential"),folder=join(root,"mapped");
  mkdirSync(folder);
  writeFileSync(tokenFile,paired.token,{mode:0o600});
  const origin="https://fixture.ts.net";
  grantMac({file,tokenFile,origin,device:paired.device,projects:[{folder,projectId,files:"read",providers:["codex"]}]});
  send(local);
  const stop=new AbortController(),calls=[];
  const row={project,taskId:read(local).tasks[0].id,thread:local};
  let count=0,now=Date.now();
  await runMac(file,{signal:stop.signal,tickMs:1,availableMemory:()=>2**32,available:()=>true,
    provider:async input=>{
      input.verifyLaunch();
      assert.equal(input.agent.folder,folder);
      calls.push(input);
      input.onActivity("Inspecting "+folder);
      return "Reply from "+folder;
    },
    fetch:async(url,options)=>{
      assert.equal(url,origin+"/api/residents/mac");
      assert.equal(options.redirect,"error");
      assert.ok(!options.body.includes(folder));
      assert.ok(!options.body.includes(paired.token));
      const poll=JSON.parse(options.body);
      const response=api.exchangeMac(poll,options.headers.Authorization.slice(7),now+=1200);
      const state=selectTask(read(local),row);
      if (state.turns.length===1 && state.turns[0].answer) {
        const follow=message(state,row,"Explain more",true);
        assert.equal(follow.useDefaultEdits,false);
        api.mutate(follow);
      }
      if (state.turns[1]?.answer || ++count>12) stop.abort();
      return Response.json(response);
    }});
  assert.equal(calls.length,2);
  assert.equal(calls[1].task.id,row.taskId);
  assert.equal(calls[1].history[0].answer,"Reply from [project]");
  assert.equal((await load()).snapshot(local).turns[1].answer,"Reply from [project]");
});

test("explicit repository selection, independent claims, disconnect and no implicit clone",async t=>{
  const {api,worker,send,cloud}=await setup(t);
  const repo={name:"fixture/project",id:2026,branch:"main"};
  process.env.DECK_REPOSITORIES=JSON.stringify([repo]);
  assert.throws(()=>api.connectRepository("Unknown",{...repo,id:456}));
  const remote=worker();
  send(cloud);
  const [original]=remote().work;
  assert.equal(original.turn.repository,undefined);
  remote([report(original,{result})]);
  const project=api.connectRepository("Reviewed",repo);
  const chat=()=>api.mutate({action:"chat",execution:"cloud",project,provider:"codex",prompt:"Review"});
  chat();chat();
  assert.deepEqual(remote().work,[]);
  const {work}=remote([],{repositories:true});
  assert.equal(work.length,2);
  assert.ok(work.every(w=>w.turn.repository.id===repo.id));
  const checkout={branch:"deck/task-"+work[0].turn.taskId,head:"a".repeat(40),changed:2};
  remote(work.map(w=>report(w,{checkout})),{repositories:true});
  assert.equal(api.snapshot(work[0].turn.thread,project).tasks[0].checkout.changed,2);
  assert.equal(api.snapshot(work[1].turn.thread,project).tasks[0].checkout,undefined);
  api.mutate({action:"disconnectRepository",project,repositoryId:repo.id});
  assert.equal(remote(work.map(w=>report(w))).cancel.length,2);
  assert.throws(chat,/disconnected/);
});

test("handoff locks the project, survives a lost publication receipt and changes only the binding",async t=>{
  const {api,worker,project,cloud,read,send,advance,paired,projectId}=await setup(t);
  const {DatabaseSync}=await import("node:sqlite");
  const repo={name:"sample/project",id:54,branch:"main"};
  process.env.DECK_PUBLISH_REPOSITORIES=String(repo.id);
  process.env.DECK_REPOSITORIES=JSON.stringify([repo]);
  const db=new DatabaseSync(join(api.dataDir,"state.sqlite"));
  db.prepare("INSERT INTO repository_grants(folder,repository) VALUES(?,?)").run(project,JSON.stringify(repo));
  db.close();
  const state=()=>read(cloud).tasks[0];
  const change=(decision,extra={})=>api.mutate({action:"handoff",thread:cloud,taskId:state().id,project,execution:"local",
    routeRevision:state().routeRevision,operationId:state().transfer?.id,decision,...extra});
  send(cloud);
  assert.throws(()=>change("begin"),/pending/);
  const poll=worker(),mac=worker(paired);
  const [job]=poll([],{repositories:true}).work;
  poll([report(job,{result})]);
  const before=state();
  const success=read(cloud).turns[0];
  api.mutate({action:"remember",thread:cloud,project,sourceTurnId:success.id,text:"Keep this fact"});
  const xp=api.dashboard().partners;
  change("begin");
  assert.throws(()=>send(cloud),/handoff/);
  change("cancel");
  assert.equal(state().execution,"cloud");
  change("begin");
  const run=(worker,operation)=>worker([],{operations:true,operation,repositories:true}).operation;
  const review={base:"a".repeat(40),head:"b".repeat(40),remote:"a".repeat(40),tree:"c".repeat(40),files:["test.txt"],branch:"main",commits:[]};
  const inspect=run(poll);
  run(poll,{attempt:inspect.claim.attempt,result:review});
  change("transfer",{tree:review.tree});
  const publish=run(poll);
  assert.equal(publish.stage,"publish");
  advance(25000);
  assert.equal(state().execution,"cloud");
  // Test clock runs ahead of the wall clock. Age the persisted lease to simulate a restart.
  const copy=new DatabaseSync(join(api.dataDir,"state.sqlite"));
  copy.exec("UPDATE transfers SET data=json_set(data,'$.claim.seen',0)");
  copy.close();
  change("recover");
  const replacement=worker();
  const recovery=run(replacement);
  assert.equal(recovery.stage,"recover");
  const commit="d".repeat(40);
  run(replacement,{attempt:recovery.claim.attempt,result:{commit,tree:review.tree}});
  const target=run(mac);
  assert.equal(target.projectId,projectId);
  assert.equal((await load()).snapshot(cloud).tasks[0].execution,"cloud");
  run(mac,{attempt:target.claim.attempt,result:{commit}});
  run(mac,{attempt:target.claim.attempt,result:{commit}});
  assert.equal(state().execution,"local");
  assert.equal(state().routeRevision,2);
  assert.equal(state().objective,before.objective);
  assert.equal(read(cloud).facts[0].text,"Keep this fact");
  assert.deepEqual(read(cloud).turns,[success]);
  assert.deepEqual(api.dashboard().partners,xp);
  change("begin",{execution:"cloud"});
  change("latest");
  const back=run(replacement);
  const checkout={branch:"deck/task-"+back.id,head:commit,changed:0};
  run(replacement,{attempt:back.claim.attempt,result:{commit,checkout}});
  assert.equal(state().checkout.branch,checkout.branch);
  assert.notEqual(back.id,state().id);
  assert.equal(state().execution,"cloud");
  assert.equal(state().routeRevision,3);
});

test("decisions are consumed once and publication recovery only permits remote verification",async t=>{
  const {api,worker}=await setup(t);
  const repo={name:"sample/publish",id:654,branch:"main"};
  process.env.DECK_REPOSITORIES=JSON.stringify([repo]);
  process.env.DECK_PUBLISH_REPOSITORIES=String(repo.id);
  const project=api.connectRepository("Publishing",repo);
  const thread=api.mutate({action:"chat",project,provider:"codex",execution:"cloud"});
  const state=()=>api.snapshot(thread,project).tasks[0];
  const action=(decision,extra={})=>{
    const {id:taskId,routeRevision,transfer}=state();
    return api.mutate({action:"handoff",thread,taskId,routeRevision,decision,project,
      operationId:transfer?.id,tree:transfer?.review?.tree,commit:transfer?.commit,destination:transfer?.branch,...extra});
  };
  const remote=worker();
  const poll=operation=>remote([],{operations:true,repositories:true,operation}).operation;
  const result=(op,result)=>poll({attempt:op.claim.attempt,result});
  action("previewDelivery");
  const commit="c".repeat(40),base="b".repeat(40);
  result(poll(),{head:base,base,tree:"a".repeat(40),remote:base,branch:"main",files:["test.txt"],diff:"change",commits:[]});
  action("commit");
  assert.throws(()=>action("commit"));
  result(poll(),{commit});
  assert.throws(()=>action("main",{destination:"main",confirmation:"push main"}));
  assert.throws(()=>action("push",{commit:base}));
  action("push");
  result(poll(),{error:"Lost response"});
  assert.throws(()=>action("push"));
  action("verify");
  const verification=poll();
  assert.equal(verification.action,"verify");
  result(verification,{commit});
  assert.equal(state().transfer.stage,"pushed");
  assert.equal(state().routeRevision,1);
  action("cancel");
  assert.equal(state().transfer,undefined);
});

test("one persistent agent can use Cloud on a second project while its Mac queue waits",async t=>{
  const {api,paired,local,read,send,worker,project}=await setup(t,true);
  const {createProject}=await import("./resident-cloud.mjs");
  assert.throws(()=>api.mutate({action:"chat",provider:"codex",project}),/Choose Local/);
  const folder=createProject("Second",[]);
  const {projectId}=api.dashboard().projects.find(p=>p.folder===folder);
  api.grantMacProject(paired.device,projectId);
  api.mutate({action:"addProject",thread:local,folder});
  const task=api.snapshot(local,folder).tasks[0];
  assert.equal(task.projectId,projectId);
  assert.equal(task.execution,"local");
  const target={thread:local,project:folder,taskId:task.id};
  api.mutate({action:"chooseHost",...target,execution:"cloud",routeRevision:1});
  const message={action:"send",...target,prompt:"Second project",requestId:randomUUID()};
  assert.throws(()=>api.mutate(message),/location changed/);
  send(local);
  api.mutate({...message,execution:"cloud",routeRevision:2});
  const remote=worker();
  const [job]=remote().work;
  assert.equal(job.turn.taskId,task.id);
  remote([report(job,{result})]);
  assert.equal(read(local).turns[0].status,"queued");
  assert.equal(worker(paired)().work[0].turn.taskId,read(local).tasks[0].id);
});

test("read-only Macs reject edits and stopped writers require a project review",async t=>{
  const {api,paired,local,read,send,worker,project,projectId}=await setup(t);
  const mac=worker(paired);
  mac([],{capabilities:[{projectId,provider:"codex",files:"read"}]});
  const taskId=read(local).tasks[0].id;
  const edit=()=>send(local,randomUUID(),{permissions:{config:"isolated",mcp:"restricted",servers:[],files:"write"},
    writeApproval:{taskId,cwd:project,prompt:"Inspect"}});
  assert.throws(edit,/Mac edit/);
  mac();
  edit();
  const [job]=mac().work;
  api.mutate({action:"stop",id:job.turn.id});
  mac([report(job,{result})]);
  assert.ok(read(local).tasks[0].reconcile);
  assert.throws(()=>send(local),/Reconcile/);
  api.reconcileWrite(job.turn.id,job.turn.attempt);
  assert.ok(!read(local).tasks[0].reconcile);
});

test("linking a Local task needs explicit storage consent and preserves existing server files",async t=>{
  const {api,project,local,read,send}=await setup(t);
  const {writeFileSync,unlinkSync}=await import("node:fs");
  const repository={name:"fixture/explicit",id:909,branch:"main"};
  process.env.DECK_REPOSITORIES=JSON.stringify([repository]);
  const task=()=>read(local).tasks[0];
  const begin={action:"handoff",project,thread:local,taskId:task().id,execution:"cloud",routeRevision:1,decision:"begin",repository};
  assert.throws(()=>api.mutate(begin),/Confirm/);
  const link=()=>api.mutate({...begin,consent:true});
  const marker=join(project,"old-import");
  writeFileSync(marker,"Retain");
  assert.throws(link,/existing server files/);
  unlinkSync(marker);
  send(local);
  assert.throws(link,/pending/);
  assert.equal(api.dashboard().projects[0].repository,undefined);
  api.mutate({action:"stop",id:read(local).turns[0].id});
  link();
  assert.equal(task().transfer.stage,"inspect");
  assert.equal(task().id,begin.taskId);
  assert.equal(task().execution,"local");
  assert.equal(api.dashboard().projects[0].repository.id,repository.id);
});

test("explicit cloud chat delivery stops at each requested GitHub boundary and never replays",async t=>{
  const {api,worker}=await setup(t);
  const repo={name:"company/example",id:654,branch:"main"};
  process.env.DECK_REPOSITORIES=JSON.stringify([repo]);
  process.env.DECK_PUBLISH_REPOSITORIES="654";
  const project=api.connectRepository("Cloud Git",repo);
  const thread=api.mutate({action:"chat",project,provider:"codex",execution:"cloud"});
  const state=()=>api.snapshot(thread,project);
  const taskId=state().tasks[0].id;
  const send=(prompt,extra={})=>api.mutate({action:"send",project,thread,taskId,routeRevision:1,
    execution:"cloud",prompt,requestId:randomUUID(),...extra});
  const remote=worker();
  const poll=operation=>remote([],{operations:true,repositories:true,operation}).operation;
  const step=(action,result)=>{
    const op=poll();
    assert.equal(op.action ?? op.stage,action);
    poll({attempt:op.claim.attempt,result});
    return op;
  };
  const commit="c".repeat(40),base="b".repeat(40),merged="d".repeat(40);
  const review={head:base,base,tree:"a".repeat(40),remote:base,branch:"main",files:["test.txt"],diff:"change",commits:[]};
  assert.throws(()=>send("/git push main"),/pull request/);
  assert.throws(()=>send("/git pr",{execution:"local"}),/Cloud/);
  assert.throws(()=>send("/git pr",{routeRevision:2}),/location changed/);
  assert.throws(()=>send("/git pr",{images:["invalid"]}),/alone/);
  assert.throws(()=>send("/git pr\nmerge"),/Use/);
  assert.throws(()=>send("/git merge"),/Use/);
  assert.equal(poll(),undefined);
  const requestId=randomUUID();
  send("/git pr",{requestId});
  send("/git pr",{requestId});
  assert.equal(state().turns.length,1);
  step("inspect",review);step("commit",{commit});step("push",{commit});step("pr",{commit,number:17});
  assert.equal(poll(),undefined);
  assert.match(state().turns[0].answer,/pull\/17/);
  send("/git merge");
  step("checks",{commit,ready:false,checks:["pending"]});
  assert.equal(poll(),undefined);
  send("/git merge");
  step("checks",{commit,ready:true,checks:["pass"]});
  step("merge",{commit,merged});
  assert.equal(state().tasks[0].transfer.merged,merged);
  send("/git pr",{requestId});
  assert.equal(poll(),undefined);
  process.env.DECK_MAIN_REPOSITORIES="654";
  send("/git push main");
  step("inspect",review);step("commit",{commit});
  assert.equal(step("main",{commit,main:true}).confirmation,"push main");
  assert.equal(state().tasks[0].transfer.main,true);
  send("/git pr merge");
  step("inspect",{...review,files:[]});
  assert.equal(poll(),undefined);
  send("/git pr merge");
  step("inspect",review);step("commit",{commit});step("push",{commit});step("pr",{commit,number:18});
  step("checks",{commit,ready:true,checks:[]});step("merge",{commit,merged});
  send("/git push branch");
  step("inspect",review);step("commit",{commit});step("push",{error:"lost response"});
  assert.equal(state().tasks[0].transfer.stage,"uncertain");
  assert.equal(poll(),undefined);
});

test("catalog labels and reversible archive preserve project, task and turn identities across restarts",async t=>{
  const {api,project,local,send,read}=await setup(t);
  const repos=["one/agent-deck","two/agent_deck"].map((name,i)=>({name,id:i+1,branch:"master"}));
  process.env.DECK_REPOSITORIES=JSON.stringify(repos);
  const folder=api.connectRepository("agent-deck",repos[0]);
  api.connectRepository("unrelated",repos[1]);
  const id=api.dashboard().projects.find(p=>p.folder===folder).projectId;
  const thread=api.mutate({action:"chat",project:folder,execution:"cloud",provider:"codex",prompt:"Hello"});
  send(local);
  const original=read(local);
  const before=api.snapshot(thread,folder);
  assert.equal(before.projects[0].name,"General Workspace");
  assert.equal(before.projects.find(p=>p.folder===folder).name,"Agent Deck · one/agent-deck");
  assert.throws(()=>api.snapshot(thread,project),/access unavailable/);
  for (const value of [id,""]) {
    process.env.DECK_ARCHIVED_PROJECT_IDS=value;
    const reopened=await load();
    const projects=reopened.dashboard().projects;
    assert.equal(projects.find(p=>p.projectId===id).group,value?"Archived":"GitHub projects");
    for (const [owner,path,old] of [[thread,folder,before],[local,project,original]]) {
      const view=reopened.snapshot(owner,path);
      assert.equal(view.project,path);
      assert.deepEqual(view.tasks,old.tasks);
      assert.deepEqual(view.turns,old.turns);
    }
  }
  process.env.DECK_REPOSITORIES="[]";
  assert.equal(api.snapshot(thread,folder).projects.find(p=>p.folder===folder).repository.revoked,true);
});

test("Local to Cloud to Local keeps the same task and unrelated Mac changes",async t=>{
  const {api,worker,paired,project,local,read,send}=await setup(t);
  const {runHandoff}=await import("./resident-handoff.mjs");
  const {trustedGit,checkout}=await import("./resident-git.mjs");
  const {readFileSync,writeFileSync}=await import("node:fs");
  const root=process.env.HOME,folder=join(root,"mac"),remote=join(root,"remote.git");
  const git=(...args)=>trustedGit(root,args,{fixture:true});
  await git("init","-b","master",folder);
  const file=join(folder,"work.txt");
  writeFileSync(file,"original");
  await git("-C",folder,"add","work.txt");
  await git("-C",folder,"commit","-m","initial");
  await git("clone","--bare",folder,remote);
  await git("-C",folder,"remote","add","origin",remote);
  const repo={id:707,name:"fixture/round-trip",branch:"master"};
  process.env.DECK_REPOSITORIES=JSON.stringify([repo]);
  process.env.DECK_PUBLISH_REPOSITORIES=String(repo.id);
  const options={env:{...process.env,DECK_GIT_ROOT:join(root,"private")},fixture:true,remote,authorize:async()=>({remote,fixture:true})};
  const mac=worker(paired),cloud=worker();
  send(local);
  const [job]=mac().work;
  mac([report(job,{result})]);
  const state=()=>read(local).tasks[0];
  const taskId=state().id, history=read(local).turns;
  const decide=(decision,execution,extra={})=>api.mutate({action:"handoff",project,thread:local,taskId,
    routeRevision:state().routeRevision,operationId:state().transfer?.id,tree:state().transfer?.review?.tree,execution,decision,...extra});
  async function run(host) {
    const poll=operation=>host([],{operations:true,repositories:true,operation}).operation;
    const op=poll();
    assert.equal(op.taskId,taskId);
    const result=await runHandoff(op,host===mac ? {...options,local:{folder,files:"write"}} : options);
    poll({attempt:op.claim.attempt,result});
    return op;
  }
  decide("begin","cloud",{repository:repo,consent:true});
  await run(mac);
  decide("latest","cloud");
  const target=await run(cloud);
  assert.equal(state().checkout.branch,"deck/task-"+target.id);
  const work=await checkout(repo,target.id,options);
  writeFileSync(join(work.folder,"work.txt"),"from cloud");
  writeFileSync(join(folder,"notes.txt"),"keep");
  decide("begin","local");
  await run(cloud);
  decide("transfer","local");
  await run(cloud);
  writeFileSync(file,"conflicting");
  const pending=mac([],{operations:true}).operation;
  const prepare=()=>runHandoff(pending,{...options,local:{folder,files:"write"}});
  await assert.rejects(prepare(),/overlap local/);
  assert.equal(state().execution,"cloud");
  assert.equal(readFileSync(file,"utf8"),"conflicting");
  assert.equal(readFileSync(join(work.folder,"work.txt"),"utf8"),"from cloud");
  // Simulate resolving the conflict on the disposable Mac before acknowledging.
  writeFileSync(file,"original");
  mac([],{operations:true,operation:{attempt:pending.claim.attempt,result:await prepare()}});
  assert.equal(state().id,taskId);
  assert.equal(state().execution,"local");
  assert.equal(state().checkout.branch,"master");
  assert.equal(readFileSync(file,"utf8"),"from cloud");
  assert.equal(readFileSync(join(folder,"notes.txt"),"utf8"),"keep");
  assert.deepEqual(read(local).turns,history);
});

async function cloudPair(t) {
  const setupData=await setup(t,false,true);
  const {project,worker,read}=setupData;
  const api=await load();
  const create=name=>api.mutate({action:"create",execution:"cloud",profile:{
    name,folder:project,provider:"codex",model:"",memory:"private",instructions:"role",routine:"",intervalMinutes:0}});
  const lead=create("Commando"), forge=create("Forge");
  const taskId=read(lead).tasks[0].id;
  const send=(extra={})=>api.mutate({action:"send",thread:lead,taskId,project,execution:"cloud",
    routeRevision:1,requestId:randomUUID(),prompt:"Edit the file README and add a heading",
    useDefaultEdits:true,permissions:{files:"write",config:"isolated",mcp:"restricted",servers:[]},
    expectedRoutes:[{id:lead,provider:"codex",model:""}],reasoning:"auto",...extra});
  return {lead,forge,api,send,poll:worker(),read:()=>read(lead),taskId,project};
}

const proposed={...result,answer:"Plan\n```forge-brief\nAdd heading and check formatting.\n```"};
test("Cloud Commando plans read-only and Forge implements once in the same task",async t=>{
  const {lead,forge,send,poll,read,taskId,project}=await cloudPair(t);
  assert.equal(read().autoForge,true);
  const requestId=randomUUID();
  send({requestId});send({requestId});
  const [plan]=poll().work;
  assert.equal(plan.agent.id,lead);
  assert.match(plan.agent.instructions,/forge-brief/);
  assert.equal(plan.turn.permissions.files,"read");
  const [job]=poll([report(plan,{result:proposed})]).work;
  assert.equal(job.agent.id,forge);
  assert.equal(job.agent.folder,project);
  assert.equal(job.turn.taskId,taskId);
  assert.equal(job.turn.permissions.files,"write");
  assert.equal(job.turn.prompt,plan.turn.prompt);
  assert.match(job.agent.instructions,/Add heading/);
  assert.equal(job.agent.memory,"");
  assert.deepEqual(job.history,[]);
  const {cloudWrite}=await import("./resident-cloud.mjs");
  cloudWrite(job.agent,job.turn);
  assert.deepEqual(poll([report(job,{result:proposed})]).work,[]);
  assert.deepEqual(read().turns.map(x=>[x.agent,x.status]),[[lead,"completed"],[forge,"completed"]]);
});

for (const reason of ["read","answer","invalid","stop","paused","newer"]) test("Cloud Forge skips "+reason,async t=>{
  const {forge,api,send,poll,read}=await cloudPair(t);
  const question={prompt:"Explain",permissions:undefined,useDefaultEdits:false};
  send(reason==="read"?question:{});
  const [plan]=poll().work;
  if (reason==="stop") api.mutate({action:"stop",id:plan.turn.id});
  if (reason==="paused") api.mutate({action:"pause",id:forge});
  if (reason==="newer") send(question);
  const reply=reason==="answer"?result:reason==="invalid"?{...result,answer:proposed.answer+"\n"+proposed.answer}:proposed;
  const jobs=poll([report(plan,{result:reply})]).work;
  assert.ok(!jobs.some(j=>j.agent.id===forge));
  assert.ok(!read().turns.some(j=>j.agent===forge));
});

test("Forge reuses the exact connected checkout after a Cloud restart and respects revoked access",async t=>{
  const {lead,forge,api,poll,send}=await cloudPair(t);
  const repo={name:"fixture/project",id:2026,branch:"main"};
  process.env.DECK_REPOSITORIES=JSON.stringify([repo]);
  const project=api.connectRepository("Reviewed",repo);
  for (const thread of [lead,forge]) api.mutate({action:"addProject",thread,folder:project});
  const taskId=api.snapshot(lead,project).tasks[0].id;
  const run=jobs=>poll(jobs,{repositories:true}).work;
  send({project,taskId});
  const [plan]=run([]);
  const checkout={branch:"deck/task-"+taskId,head:"a".repeat(40),changed:0};
  const [job]=run([report(plan,{result:proposed,checkout})]);
  assert.equal(job.agent.id,forge);
  assert.equal(job.agent.folder,project);
  assert.equal(job.turn.workspaceId,taskId);
  assert.equal(job.turn.requireExisting,true);
  assert.deepEqual(job.turn.repository,repo);
  send({project,taskId,alongside:true,prompt:"What is the format?",useDefaultEdits:false,
    permissions:{files:"read",config:"isolated",mcp:"restricted",servers:[]}});
  const [side]=run([report(job)]);
  assert.ok(side.turn.workspaceId && side.turn.workspaceId!==job.turn.workspaceId);
  assert.equal(side.turn.permissions.files,"read");
  run([report(job,{result,checkout}),report(side,{result})]);
  const reopened=await load();
  assert.deepEqual(reopened.snapshot(lead,project).turns.filter(x=>x.taskId===taskId).map(x=>x.handoff),["planner","implementation"]);
  send({project,taskId});
  const [second]=run([]);
  reopened.mutate({action:"revokeProject",thread:forge,folder:project});
  assert.deepEqual(run([report(second,{result:proposed,checkout})]),[]);
  assert.match(reopened.snapshot(lead,project).turns.at(-1).answer,/Forge was not started/);
});

test("Cloud Forge receives only peer-approved facts and allows a snapshot question during writes",async t=>{
  const {lead,forge,api,send,poll,read,project}=await cloudPair(t);
  const readOnly={permissions:{files:"read",config:"isolated",mcp:"restricted",servers:[]},useDefaultEdits:false};
  send({...readOnly,prompt:"/remember Private context"});
  send({...readOnly,prompt:"/remember Use sentence case headings"});
  const share={action:"shareMemory",thread:lead,project,id:read().facts[1].id,revision:0,audience:forge};
  api.mutate(share);
  send();
  const [plan]=poll().work;
  const [job]=poll([report(plan,{result:proposed})]).work;
  assert.equal(job.agent.id,forge);
  assert.deepEqual(job.facts.map(f=>f.text),["Use sentence case headings"]);
  assert.equal(job.facts[0].thread,forge);
  assert.ok(!JSON.stringify(job.facts).includes(read().facts[1].sourceTurnId));
  // An unrelated checkout needs neither a snapshot worker nor a shared lock.
  const {createProject}=await import("./resident-cloud.mjs");
  const other=createProject("Second",[]);
  api.mutate({action:"addProject",thread:lead,folder:other});
  send({...readOnly,alongside:true,project:other,taskId:api.snapshot(lead,other).tasks[0].id,prompt:"What is in this folder?"});
  const [separate]=poll([report(job)]).work;
  assert.equal(separate?.agent.folder,other);
  assert.ok(!separate.turn.snapshotOnly);
  poll([report(job),report(separate,{result})]);
  send({...readOnly,alongside:true,prompt:"What is our heading style?"});
  assert.deepEqual(poll([report(job)]).work,[],"older worker must respect the shared checkout lock");
  const [question]=poll([report(job)],{snapshotQuestions:true}).work;
  assert.equal(question.turn.snapshotOnly,true);
  assert.equal(question.turn.permissions.files,"read");
  assert.equal(read().turns.find(t=>t.id===job.turn.id).status,"running");
  poll([report(job,{result}),report(question,{result})]);
  send();
  const [again]=poll().work;
  api.mutate({...share,audience:"private",revision:1});
  const [revoked]=poll([report(again,{result:proposed})]).work;
  assert.deepEqual(revoked.facts,[]);
});

async function interruptedFixture(t,repository=true) {
  const {api,cloud,project:primary,worker,advance}=await setup(t);
  const repo={name:"fixture/recovery",id:8291,branch:"main"};
  process.env.DECK_REPOSITORIES=JSON.stringify([repo]);
  const project=repository ? api.connectRepository("Recovery",repo) : primary;
  if (repository) api.mutate({action:"addProject",thread:cloud,folder:project});
  const read=()=>api.snapshot(cloud,project);
  const taskId=read().tasks[0].id;
  const sibling=api.mutate({action:"newTask",thread:cloud,project,title:"Independent"});
  const edit=(id=taskId)=>api.mutate({action:"send",thread:cloud,project,taskId:id,requestId:randomUUID(),
    permissions:{config:"isolated",mcp:"restricted",servers:[],files:"write"},prompt:"Edit",
    writeApproval:{taskId:id,cwd:project,prompt:"Edit"}});
  const remote=worker();
  const poll=(...jobs)=>remote(jobs,{repositories:true}).work;
  edit();
  const [job]=poll();
  const clean={branch:"deck/task-"+taskId,head:"a".repeat(40),changed:0,clean:true};
  const stop=()=>api.mutate({action:"stop",id:job.turn.id});
  const finish=(recovery)=>poll(report(job,{result:{...result,answer:"",error:"Stopped"},checkout:recovery?.after,recovery}));
  const review=()=>read().tasks.find(t=>t.id===taskId).recovery;
  const resume={action:"resumeWrite",thread:cloud,taskId,project,routeRevision:1,confirmed:true,
    turnId:job.turn.id,attempt:job.turn.attempt,queued:0};
  return {api,edit,sibling,job,poll,clean,stop,finish,review,resume,read,advance,worker};
}

test("failed preflight and verified clean cancellation do not strand a write lock",async t=>{
  const {api,job,poll,clean,stop,finish,review,edit}=await interruptedFixture(t);
  stop();
  finish({state:"stopped",before:clean,after:clean});
  assert.equal(review(),undefined);
  assert.deepEqual(api.holds(),[]);
  edit();
  const [next]=poll();
  assert.notEqual(next.turn.id,job.turn.id);
  poll(report(next,{recovery:{state:"not-started"},result:{...result,answer:"",error:"Config unavailable"}}));
  assert.deepEqual(api.holds(),[]);
});

test("dirty checkout holds only its task, review survives restart and never replays the stopped edit",async t=>{
  const {api,edit,sibling,clean,stop,finish,review,resume,read,poll}=await interruptedFixture(t);
  stop();
  finish({state:"stopped",before:clean,after:{...clean,changed:7,clean:false}});
  assert.equal(review().changed,7);
  assert.equal(review().isolated,true);
  assert.equal(read().tasks.find(t=>t.id===sibling).reconcile,false);
  assert.throws(()=>edit(),/Reconcile/);
  edit(sibling);
  const [other]=poll();
  assert.equal(other.turn.taskId,sibling);
  poll(report(other,{result}));
  for (const stale of [{taskId:sibling},{attempt:randomUUID()},{turnId:randomUUID()},{queued:1},{routeRevision:2},{confirmed:false},{controlRevision:5}])
    assert.throws(()=>api.mutate({...resume,...stale}));
  const reopened=await load();
  reopened.mutate(resume);
  assert.deepEqual(reopened.holds(),[]);
  assert.throws(()=>reopened.mutate(resume));
  assert.deepEqual(poll(),[]);
  assert.equal(read().turns[0].status,"stopped");
  edit();
  const [next]=poll();
  assert.equal(next.turn.requireExisting,true);
  assert.equal(next.turn.workspaceId,resume.taskId);
});

test("shared folder stays blocked until explicit review of the current queue",async t=>{
  const {api,edit,sibling,stop,finish,review,resume,read,poll}=await interruptedFixture(t,false);
  edit(sibling);
  stop();
  assert.deepEqual(finish({state:"stopped"}),[]);
  assert.equal(read().tasks.find(t=>t.id===sibling).recovery.other,true);
  assert.equal(review().queued,1);
  assert.throws(()=>edit(sibling),/Reconcile/);
  assert.throws(()=>api.mutate(resume),/queue changed/);
  api.mutate({...resume,queued:1});
  assert.equal(poll()[0].turn.taskId,sibling);
});

test("lost worker delivery cannot be acknowledged in the browser, even with a prior clean poll",async t=>{
  const {api,job,poll,clean,review,resume}=await interruptedFixture(t);
  poll(report(job,{checkout:clean}));
  poll();
  assert.equal(review().attempt,null);
  assert.throws(()=>api.mutate(resume));
  assert.equal(api.holds().length,1);
});

test("missing or mismatched final evidence cannot auto-clear a failed write",async t=>{
  const {clean,finish,review}=await interruptedFixture(t);
  finish({state:"stopped",before:clean,after:{...clean,head:"b".repeat(40)}});
  assert.ok(review().attempt);
});

test("legacy terminal holds upgrade to manual review without replay or a project-wide lock",async t=>{
  const {api,clean,stop,finish,review,resume,read,sibling}=await interruptedFixture(t);
  stop();
  finish({state:"stopped",before:clean,after:{...clean,clean:false,changed:7}});
  const {DatabaseSync}=await import("node:sqlite");
  const db=new DatabaseSync(join(api.dataDir,"state.sqlite"));
  db.exec(`DROP TRIGGER require_routed_claim;
    DROP VIEW write_blocks;
    DROP TABLE write_attempts;
    CREATE TRIGGER require_routed_claim BEFORE UPDATE OF status ON turns BEGIN SELECT RAISE(ABORT,'legacy'); END;
    DELETE FROM checkout_observations;`);
  db.close();
  const restarted=await load();
  assert.equal(restarted.holds().length,1);
  assert.equal(review().attempt,resume.attempt);
  assert.equal(review().changed,null);
  assert.equal(read().tasks.find(t=>t.id===sibling).reconcile,false);
  restarted.mutate(resume);
  assert.deepEqual(restarted.holds(),[]);
  assert.deepEqual(read().turns.map(turn=>turn.status),["stopped"]);
});

for (const size of [8295, 16001, 101000]) test("Cloud preserves a "+size+" character Forge brief and long original request",async t=>{
  const {forge,send,poll,read}=await cloudPair(t);
  const prompt="Edit the UI. "+"Keep all requirements. ".repeat(5000)+"End of original request.";
  const brief="x".repeat(size-4)+" END";
  send({prompt});
  const [plan]=poll().work;
  assert.equal(plan.turn.prompt,prompt);
  assert.doesNotMatch(plan.agent.instructions,/maximum 8000/);
  const reply={...result,answer:"\x60\x60\x60forge-brief\n"+brief+"\n\x60\x60\x60"};
  const [job]=poll([report(plan,{result:reply})]).work;
  assert.equal(job.agent.id,forge);
  assert.equal(job.turn.prompt,prompt);
  assert.ok(job.agent.instructions.endsWith(JSON.stringify(brief)));
  assert.equal(read().turns.filter(turn=>turn.agent===forge).length,1);
});

test("live progress stays on its originating turn, including after completion",async t=>{
  const {send,poll,read}=await cloudPair(t);
  send();
  const [plan]=poll().work;
  const [forge]=poll([report(plan,{result:proposed})]).work;
  const progress={checks:[{label:"Build",state:"running"}],note:"Checking layout"};
  poll([report(forge,{progress})]);
  assert.deepEqual(read().turns.at(-1).progress,progress);
  progress.checks[0].state="passed";
  poll([report(forge,{progress,result})]);
  assert.equal(read().turns.at(-1).progress.checks[0].state,"passed");
  assert.equal(read().turns[0].progress,undefined);
});
