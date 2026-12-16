// Exercise the packaged server and detached worker with local stand-in CLIs.

import test from "node:test";
import {outcome,problem,missionProgress,reviewFindings} from "../src/lib/mission-summary.ts";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";

test("missions use isolated worktrees, dependencies, checkpoints and combined QA", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),"deck-team-"));
  const project = path.join(root, "project with spaces");
  await fs.mkdir(project);
  const server = path.resolve(process.argv[2] || "dist/stage/server/server.js");
  await fs.access(server);
  await fs.symlink(path.join(path.dirname(process.execPath),"npm"),path.join(root,"npm"));
  await fs.symlink(process.execPath, path.join(root,"node"));
  await fs.writeFile(path.join(root,".zshenv"), 'export PATH="$HOME:/usr/bin:/bin"\n');
  await fs.writeFile(path.join(root,".zlogin"), 'export PATH="$HOME:/usr/bin:/bin"\n');
  for (const agent of ["claude","codex"]) {
    await fs.writeFile(path.join(root, agent), `#!${process.execPath}
const fs = require("node:fs");
if(process.argv.includes("app-server")) {
  const file=process.env.HOME+"/quota";
  const usedPercent=fs.existsSync(file)?Number(fs.readFileSync(file,"utf8")):7;
  require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
    const {id}=JSON.parse(line);
    if(id===1)console.log(JSON.stringify({id,result:{}}));
    if(id===2)console.log(JSON.stringify({id,result:{rateLimits:{primary:{usedPercent,windowDurationMins:10080,resetsAt:2000000000}}}}));
  });
  return;
}
const input=fs.readFileSync(0,"utf8");
const args=process.argv;
if(input.includes("check routing")) {
  const expected=/^(Plan a coding|Reassess)/.test(input)?"planner-id":input.startsWith("Independently")?"review-id":input.includes("Assignment\\nbeta\\n")?"second-id":"builder-id";
  const provider=expected==="second-id"?"claude":"codex";
  if(!args[1].endsWith("/"+provider)||!args.includes("--model")||args[args.indexOf("--model")+1]!==expected)process.exit(14);
}
let result;
if(input.startsWith("Plan a coding")) {
  result=JSON.stringify([{title:"alpha",depends:[]},{title:"beta",depends:[]},{title:"combine",depends:[1,2]}]);
  if(input.includes("large team"))result=JSON.stringify([...JSON.parse(result),{title:"four"},{title:"five"},{title:"six",depends:[3,5]},...["seven","eight","nine","ten"].map(title=>({title}))]);
  if(input.includes("long plan"))result=JSON.stringify(Array.from({length:6},(_,i)=>({title:(i===5?"y":"x").repeat(980)})));
} else if(input.startsWith("Reassess")) {
  if(!fs.existsSync("combined.txt")||fs.existsSync("extra2.txt"))process.exit(17);
  if(input.includes("bad dependency")) {
    result=input.includes("try again")?"[]":JSON.stringify([{title:"cycle",depends:[4]}]);
  } else if(input.includes("resolved gap"))result="[]";
  else result=JSON.stringify([{title:fs.existsSync("extra1.txt")?"extra2":"extra1",reason:"Additional corpus required to implement the missing adapter"}]);
} else if(input.startsWith("Independently")) {
  if(!fs.existsSync("combined.txt")) process.exit(8);
  if(input.includes("large team")&&(!fs.existsSync("six.txt")||!input.includes('"title":"six"')))process.exit(19);
  result="VERDICT: PASS\\nPROJECT LESSON: Test the combined result.";
} else {
  const name=input.split("Assignment\\n")[1].split("\\n")[0];
  if(input.includes("live exchange")&&["alpha","beta"].includes(name)) {
    const outbox=fs.readdirSync(".").find(f=>f.endsWith("-outbox.txt"));
    const inbox=fs.readdirSync(".").find(f=>f.endsWith("-inbox.jsonl"));
    function waitForPost(text) {
      for(let i=0;i<100;i++) {
        const line=fs.readFileSync(inbox,"utf8").split("\\n").find(l=>l.includes(text));
        if(line)return JSON.parse(line);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,75);
      }
      process.exit(9);
    }
    if(name==="alpha") {
      fs.appendFileSync(outbox,"QUESTION: Which endpoint?\\n");
      const response=waitForPost("Use /items");
      if(response.author!=="Builder 2")process.exit(11);
      waitForPost("Confirmed payload");
    } else {
      const q=waitForPost("Which endpoint?");
      fs.appendFileSync(outbox,"REPLY #"+q.id+": Use /items\\nCONTRACT: JSON list\\n");
      waitForPost("Confirmed payload");
    }
  }
  if(name==="beta"&&input.includes("simulate failure")&&!input.includes("recover")) process.exit(4);
  if(name==="six"&&(!fs.existsSync("five.txt")||!fs.existsSync("combined.txt")))process.exit(18);
  if(name==="combine"&&(!fs.existsSync("alpha.txt")||!fs.existsSync("beta.txt"))) process.exit(5);
  if(input.includes("quota drop")&&name==="alpha")fs.writeFileSync(process.env.HOME+"/quota","99");
  fs.writeFileSync(name+".txt","sample");
  if(input.includes("collision")&&name!=="combine") fs.writeFileSync("shared.txt",name);
  if(name==="revision"&&input.includes("local dependency")) {
    fs.writeFileSync(".gitignore","node_modules/");
    fs.mkdirSync("fixture");
    fs.writeFileSync("fixture/package.json",JSON.stringify({name:"fixture",version:"1.0.0"}));
    const dependencies={fixture:"file:fixture"};
    fs.writeFileSync("package.json",JSON.stringify({dependencies,scripts:{postinstall:"exit 1",test:"node --test"}}));
    fs.writeFileSync("package-lock.json",JSON.stringify({lockfileVersion:3,packages:{"":{dependencies},fixture:{version:"1.0.0"},"node_modules/fixture":{resolved:"fixture",link:true}}}));
  }
  if(name==="combine") {
    fs.writeFileSync("combined.txt","combined");
    fs.writeFileSync("sum.test.js","require('node:test')('addition',()=>require('node:assert').equal(1+1,2))");
  }
  result="built "+name;
  if(input.includes("expand repeatedly")||(/check routing|bad dependency|resolved gap/.test(input)&&name==="alpha"))
    result+="\\nNEEDS_CONTEXT: missing "+name+" adapter in adapter.js | requires another corpus";
  if(input.includes("no handoff"))result+="\\nNEEDS_CONTEXT: missing evidence";
}
setTimeout(()=>{
  if(args.includes("--output-last-message")) {
    fs.writeFileSync(args[args.indexOf("--output-last-message")+1],result);
    console.log(JSON.stringify({type:"turn.completed",usage:{input_tokens:12,output_tokens:2}}));
  } else {
    console.log(JSON.stringify({type:"rate_limit_event",rate_limit_info:{rateLimitType:"five_hour",utilization:0.2,resetsAt:2000000000}}));
    console.log(JSON.stringify({type:"result",result,usage:{input_tokens:3,output_tokens:2},total_cost_usd:0.05}));
  }
},input.includes("large team")&&input.startsWith("Implement only")&&!/Assignment\\n(combine|six)\\n/.test(input)?4500:350);
`, {mode:0o700});
  }
  // Bind to an ephemeral port and keep test credentials, CLI config and history isolated.
  const child = spawn(process.execPath,[server],{cwd:path.dirname(server),
    env:{HOME:root,ZDOTDIR:root,PATH:root+":/usr/bin:/bin",HOSTNAME:"127.0.0.1",PORT:"0",NODE_ENV:"production"},
    stdio:["ignore","pipe","inherit"]});
  t.after(async()=>{child.kill();await fs.rm(root,{recursive:true,force:true});});
  const url = await new Promise((resolve,reject)=>{
    const timeout = setTimeout(()=>reject(new Error("Server startup timed out")),7000);
    child.stdout.on("data",data=>{
      const port = String(data).match(/127\.0\.0\.1:(\d+)/)?.[1];
      if (port) {clearTimeout(timeout);resolve("http://127.0.0.1:"+port+"/api/missions");}
    });
  });
  const headers={"x-agent-deck":"1","content-type":"application/json"};
  const post=async body=>{
    const r=await fetch(url,{method:"POST",headers,body:JSON.stringify(body)});
    const json=await r.json();
    assert.equal(r.status,200,json.error);
    return json.mission;
  };
  const git=(...args)=>execFileSync("git",args,{cwd:project,encoding:"utf8",env:{...process.env,HOME:root}}).trim();
  git("init","-q");
  await fs.writeFile(path.join(project,"README"),"base");
  git("add","README");
  git("-c","user.name=Test","-c","user.email=test@example.test","commit","-qm","initial");
  await fs.writeFile(path.join(project,"README"),"local edits");
  const base=git("rev-parse","HEAD");
  const start={action:"start",cwd:project,builder:"codex",reviewer:"claude",goal:"add sum",mode:"testing"};
  async function until(id,expected) {
    let m;
    // A zero launch budget is a deliberate wait, not a stuck worker.
    let loadWait=0;
    for(let n=0;n<250+loadWait;n++) {
      m=(await (await fetch(url+"?id="+id,{headers})).json()).mission;
      if(m.status===expected || (expected==="parallel"&&m.jobs.filter(j=>j.state==="working").length===2)) return m;
      if(m.status==="failed") break;
      if(m.status==="running"&&m.capacity?.batch===0&&loadWait<750)loadWait++;
      await wait(80);
    }
    assert.fail(JSON.stringify([expected,m.status,m.error,m.capacity,m.jobs,m.checks]));
  }
  assert.equal((await fetch(url)).status,403);
  async function memory(cwd,fields={},status=200) {
    const r=await fetch(url+"/memory",{method:"POST",headers,body:JSON.stringify({cwd,action:"read",...fields})});
    assert.equal(r.status,status);
    return r.json();
  }
  const empty=await memory(project);
  assert.equal(empty.notes,"");
  const save={action:"save",notes:"Remember the local convention",version:empty.version};
  const saved=await memory(project,save);
  await memory(project,save,409);
  const other=path.join(root,"second");
  git("clone","-q",project,other);
  assert.equal((await memory(other)).notes,"");
  await memory(other,{...save,version:saved.version},409);
  const stale=await fetch(url,{method:"POST",headers,body:JSON.stringify({...start,memoryVersion:empty.version})});
  assert.equal(stale.status,409);
  const {id}=await post({...start,memoryVersion:saved.version});
  const planned=await until(id,"planned");
  assert.equal(planned.jobs.length,3);
  assert.equal((await memory(planned.workspace)).notes,save.notes);
  const newer=await memory(project,{...save,notes:"New convention",version:saved.version});
  await post({action:"resume",id});
  await until(id,"parallel");
  await post({action:"pause",id});
  const paused=await until(id,"paused");
  assert.deepEqual(paused.jobs.map(j=>j.state),["done","done","waiting"]);
  await post({action:"resume",id});
  const ready=await until(id,"ready");
  assert.equal(ready.verdict,"Checks passed",JSON.stringify(ready.checks));
  assert.equal(ready.events.filter(e=>e.tokens).length,5);
  assert.equal(ready.lesson,"Test the combined result.");
  assert.equal(ready.review,"VERDICT: PASS");
  for(const role of ["Planner","Builder 1","Builder 2","Builder 3","Reviewer"]) {
    assert.ok(ready.events.some(e=>e.role===role&&e.text.includes(save.notes)),role);
  }
  assert.equal((await memory(project)).notes,newer.notes);
  assert.equal(git("show",ready.branch+":combined.txt"),"combined");
  assert.equal(git("show",ready.branch+":README"),"base");
  const diff=await (await fetch(url+"?id="+id+"&diff=1",{headers})).json();
  assert.match(diff.patch,/combined.txt/);
  const guidance="revision\n"+"x".repeat(4100)+" local dependency";
  const appended=await post({action:"resume",id,guidance,revision:"scope"});
  assert.deepEqual(appended.jobs.slice(0,3),ready.jobs);
  assert.deepEqual(appended.jobs[3].depends,[1,2,3]);
  assert.equal(appended.jobs[3].title,guidance);
  assert.equal(appended.jobs[3].revision,"scope");
  const blockedSetup=await until(id,"ready");
  assert.equal(blockedSetup.verdict,"Setup blocked");
  const retry={action:"retryChecks",id,head:blockedSetup.head,install:true};
  const rejectedRetry=async body=>assert.equal((await fetch(url,{method:"POST",headers,body:JSON.stringify(body)})).status,409);
  await rejectedRetry({...retry,head:ready.head});
  const dirty=path.join(ready.workspace,"untracked");
  await fs.writeFile(dirty,"local");
  await rejectedRetry(retry);
  await fs.unlink(dirty);
  const checked=await post(retry);
  assert.equal(checked.verdict,"Checks passed",JSON.stringify(checked.checks));
  assert.equal(checked.head,blockedSetup.head);
  assert.deepEqual(checked.jobs,blockedSetup.jobs);
  assert.equal(checked.review,blockedSetup.review);
  assert.deepEqual(checked.events.slice(blockedSetup.events.length).map(e=>e.role),["QA"]);
  assert.equal(checked.events.at(-1).checks[0].name,"Dependencies");
  assert.equal(missionProgress(checked).previous.head,ready.head);
  assert.equal(git("show",ready.branch+":revision.txt"),"sample");
  const approved=await post({action:"approve",id});
  assert.equal(approved.status,"approved");
  const unsupported=await fetch(url,{method:"POST",headers,body:JSON.stringify({action:"recheck",id,job:0})});
  assert.equal(unsupported.status,400);
  const reopened=await post({action:"reopen",id});
  assert.equal(reopened.status,"ready");
  assert.equal(reopened.head,approved.head);
  assert.deepEqual(reopened.jobs,approved.jobs);
  assert.equal(reopened.review,approved.review);
  assert.equal((await post({action:"approve",id})).status,"approved");
  const second=await post({...start,goal:"simulate failure",mode:"full"});
  const optedOut=await until(second.id,"planned");
  assert.equal(optedOut.memory,undefined);
  assert.ok(!optedOut.events.some(e=>e.text.includes(newer.notes)));
  await memory(project,{action:"save",notes:"",version:newer.version});
  assert.equal((await memory(project)).notes,"");
  await post({id:second.id,action:"resume"});
  await until(second.id,"failed");
  await post({id:second.id,action:"resume",guidance:"recover"});
  const full=await until(second.id,"ready");
  assert.deepEqual(full.checks.map(c=>c.name),["Test files changed","Tests","Build","Lint","Type check"]);
  const conflict=await post({...start,goal:"collision"});
  await until(conflict.id,"planned");
  await post({id:conflict.id,action:"resume"});
  const blocked=await until(conflict.id,"failed");
  assert.match(blocked.error,/combine edits/);
  await post({id:conflict.id,action:"resume"});
  await until(conflict.id,"ready");
  const live=await post({...start,goal:"live exchange"});
  const snapshot=async id=>(await (await fetch(url+"?id="+id,{headers})).json());
  const boardPost=async (fields,status=200)=>{
    const r=await fetch(url,{method:"POST",headers,body:JSON.stringify({action:"post",id:live.id,...fields})});
    assert.equal(r.status,status);
    return r.json();
  };
  await until(live.id,"planned");
  await boardPost({kind:"reply",text:"wrong",replyTo:"unknown"},400);
  await boardPost({kind:"decision",text:"x".repeat(601)},400);
  await boardPost({kind:"update",text:"fake"},400);
  await post({id:live.id,action:"resume"});
  await until(live.id,"parallel");
  let data;
  for(let i=0;i<80;i++) {
    data=await snapshot(live.id);
    if(data.messages.some(m=>m.kind==="reply"))break;
    await wait(60);
  }
  const q=data.messages.find(m=>m.kind==="question");
  assert.equal(q?.author,"Builder 1",JSON.stringify(data.messages));
  assert.equal(data.messages.find(m=>m.kind==="reply")?.replyTo,q.id);
  assert.equal(data.mission.jobs.filter(j=>j.state==="working").length,2);
  assert.ok(data.mission.heartbeat>=data.mission.stageStarted);
  assert.equal(missionProgress(data.mission).stage,1);
  assert.equal(Object.keys(data.mission.edits).length,2);
  assert.ok(Object.values(data.mission.edits).flat().every(f=>!f.startsWith(".deck-")));
  const human=await boardPost({kind:"decision",author:"Planner",text:"Confirmed payload"});
  assert.equal(human.message.author,"You");
  const questions=async()=> (await (await fetch(url,{headers})).json()).missions.find(m=>m.id===live.id).questions;
  assert.deepEqual(await questions(),[]);
  const {message:userQuestion}=await boardPost({kind:"question",text:"Ready?"});
  assert.ok(userQuestion.id);
  assert.deepEqual(await questions(),[]);
  const result=await until(live.id,"ready");
  for(const role of ["Builder 3","Reviewer"]) {
    assert.ok(result.events.some(e=>e.role===role&&e.text.includes("JSON list")&&e.text.includes("Confirmed payload")),role);
  }
  assert.doesNotMatch(git("ls-tree","-r","--name-only",result.branch),/\.deck-/);
  assert.equal((await snapshot(live.id)).messages.filter(m=>m.kind==="question").length,2);
  assert.ok(!(await snapshot(id)).messages.some(m=>m.text.includes("Confirmed payload")));
  await boardPost({id,kind:"note",text:"Late edit"},409);
  const long=await post({...start,goal:"long plan"});
  await until(long.id,"planned");
  const longPlan=await snapshot(long.id);
  assert.ok(longPlan.messages[0].text.endsWith("y".repeat(980)));
  const large=await post({...start,goal:"large team",mode:"code"});
  const preview=await until(large.id,"planned");
  assert.equal(preview.jobs.length,10);
  assert.equal(preview.capacity.providers.codex.left,93);
  await post({action:"resume",id:large.id});
  const verified=await until(large.id,"ready");
  const firstReport=verified.events.findIndex(e=>e.text.startsWith("built "));
  const firstStarts=verified.events.slice(0,firstReport).filter(e=>e.text.startsWith("Implement only"));
  assert.equal(firstStarts.length,8);
  assert.ok(verified.jobs.every(job=>job.state==="done"));
  assert.equal(verified.verdict,"Review only");
  const low=await post({...start,goal:"quota drop",mode:"code"});
  await until(low.id,"planned");
  await post({action:"resume",id:low.id});
  const held=await until(low.id,"paused");
  assert.match(held.error,/quota/);
  assert.deepEqual(held.jobs.map(j=>j.state),["done","done","waiting"]);
  await fs.writeFile(path.join(root,"quota"),"7");
  await post({action:"resume",id:low.id});
  assert.equal((await until(low.id,"ready")).jobs[0].commit,held.jobs[0].commit);
  const codex=model=>({agent:"codex",model});
  const crew={planner:codex("planner-id"),builder:codex("builder-id"),reviewer:codex("review-id")};
  const setDefaults=body=>fetch(url+"/defaults",{method:"POST",headers,body:JSON.stringify(body)});
  assert.equal((await setDefaults({...crew,planner:codex("--bad")})).status,400);
  assert.equal((await setDefaults(crew)).status,200);
  assert.deepEqual((await (await fetch(url+"/defaults",{headers})).json()).crew,crew);
  for(const expand of [false,true]) {
    const dynamic=await post({...start,goal:expand?"expand repeatedly":"check routing UI",mode:"auto",reviewer:"codex",crew});
    await until(dynamic.id,"planned");
    await post({action:"resume",id:dynamic.id,dynamic:true,assignments:[crew.builder,expand?crew.builder:{agent:"claude",model:"second-id"},crew.builder],reviewAssignment:crew.reviewer});
    const result=await until(dynamic.id,"ready");
    assert.equal(result.jobs.length,expand?5:4);
    assert.ok(result.jobs.every(j=>j.state==="done"));
    assert.ok(result.jobs.slice(3).every(j=>j.addedByPlanner&&j.assignment.model==="builder-id"));
    assert.equal(result.events.filter(e=>e.text.startsWith("Reassess")).length,expand?2:1);
    assert.deepEqual(result.jobs[3].depends,[1,2,3]);
    assert.ok(result.jobs[3].reason);
    assert.ok((await snapshot(dynamic.id)).messages.some(p=>p.text.includes("Added builder 4")));
  }
  for(const goal of ["no handoff","resolved gap"]) {
    const simple=await post({...start,goal,mode:"auto"});
    await until(simple.id,"planned");
    await post({action:"resume",id:simple.id,dynamic:true});
    const result=await until(simple.id,"ready");
    assert.equal(result.jobs.length,3);
    assert.equal(result.events.filter(e=>e.text.startsWith("Reassess")).length,goal==="no handoff"?0:1);
  }
  const invalid=await post({...start,goal:"bad dependency",mode:"auto"});
  await until(invalid.id,"planned");
  await post({action:"resume",id:invalid.id,dynamic:true});
  const rejected=await until(invalid.id,"failed");
  assert.match(rejected.error,/Invalid plan dependencies/);
  assert.deepEqual(rejected.jobs.map(j=>j.state),["done","done","done"]);
  await post({action:"resume",id:invalid.id,guidance:"try again"});
  const recovered=await until(invalid.id,"ready");
  assert.equal(recovered.jobs.length,3);
  assert.equal(recovered.jobs[0].commit,rejected.jobs[0].commit);
  const routed=await post({...start,goal:"check routing UI",mode:"auto",install:true,reviewer:"codex",crew});
  assert.equal(routed.resolvedMode,"code");
  assert.equal(routed.install,false);
  await until(routed.id,"planned");
  await post({action:"resume",id:routed.id,assignments:[crew.builder,{agent:"claude",model:"second-id"},crew.builder],reviewAssignment:crew.reviewer});
  const complete=await until(routed.id,"ready");
  assert.equal(complete.jobs[1].assignment.agent,"claude");
  assert.equal(complete.verdict,"Review only");
  assert.deepEqual(complete.checks,[]);
  assert.ok(!complete.events.some(e=>e.text.includes("deck-browser")));
  // Simulate a saved mission from before the browser step was retired.
  const state=path.join(path.dirname(complete.workspace),"state.json");
  const old=JSON.parse(await fs.readFile(state,"utf8"));
  await fs.writeFile(state,JSON.stringify({...old,resolvedMode:"browser",install:true}));
  const revision=await post({action:"resume",id:routed.id,guidance:"revision"});
  assert.equal(revision.resolvedMode,"code");
  assert.equal(revision.install,false);
  assert.deepEqual((await until(routed.id,"ready")).checks,[]);
  const third=await post(start);
  await until(third.id,"planned");
  await post({id:third.id,action:"resume"});
  await until(third.id,"parallel");
  await post({id:third.id,action:"stop"});
  await until(third.id,"stopped");
  assert.equal(git("rev-parse","HEAD"),base);
  assert.equal(git("status","--porcelain"),"M README");
  assert.equal(await fs.readFile(path.join(project,"README"),"utf8"),"local edits");
});

test("browser retries preserve independent findings and original evidence",()=>{
  const m={jobs:[],review:"VERDICT: CHANGES REQUIRED\n1. **Missing handoff**",
    checks:[{name:"Browser",status:"failed",detail:"distDirRoot"},{name:"Tests",status:"passed"}]};
  assert.match(problem(outcome(m).issue),/preview couldn’t start/);
  m.recheck={checks:[{name:"Desktop",status:"passed"},{name:"Mobile",status:"passed"}]};
  const result=outcome(m);
  assert.equal(result.issue,undefined);
  assert.equal(result.unresolved,true);
  assert.deepEqual(result.findings,["Missing handoff"]);
  assert.match(result.suggestion,/Missing handoff/);
  assert.deepEqual(result.checks.map(c=>c.name),["Tests","Desktop","Mobile"]);
  assert.equal(m.checks[0].status,"failed");
  assert.equal(outcome({...m,review:"VERDICT: PASS"}).unresolved,false);
});

test("a revision keeps prior feedback separate until the new verdict",()=>{
  const prior={role:"Reviewer",time:10,text:"VERDICT: CHANGES REQUIRED\n1. **Incorrect total**"};
  const m={status:"running",jobs:[{state:"working"}],events:[prior,{role:"Builder 1",time:15,text:"Build"}]};
  assert.equal(missionProgress(m).start,15);
  assert.deepEqual(reviewFindings(missionProgress(m).previous.text),["Incorrect total"]);
  m.jobs[0].state="done";
  m.status="reviewing";
  assert.equal(missionProgress(m).stage,3);
  m.review="VERDICT: PASS";
  m.events.push({role:"Reviewer",text:m.review,time:21});
  m.status="ready";
  assert.equal(missionProgress(m).stage,4);
  assert.equal(missionProgress(m).previous,prior);
});

test("capacity uses dependencies, per-provider reserves, model history and active work",async()=>{
  const {chooseBuilders}=await import("./mission-capacity.mjs");
  const builder={agent:"codex",model:"x"};
  const jobs=Array.from({length:10},()=>({state:"waiting",depends:[],size:"medium"}));
  const limit={batch:8,providers:{}};
  const choose=()=>chooseBuilders(jobs,limit,builder);
  assert.deepEqual(choose(),[0,1,2,3]);
  limit.providers.codex={left:93};
  assert.equal(choose().length,8);
  jobs[0].state="working";
  jobs[1].depends=[1];
  jobs[2].size="large";
  limit.providers.codex.left=20;
  assert.deepEqual(choose(),[3]);
  jobs[4].assignment={agent:"claude",model:""};
  assert.deepEqual(choose(),[3,4]);
  limit.providers.codex.rates=[{model:"x",cost:10}];
  assert.deepEqual(choose(),[4]);
  limit.providers.claude={left:10};
  assert.deepEqual(choose(),[]);
  jobs[0].state="done";
  assert.deepEqual(choose(),[1]);
});

test("Claude quota uses the tightest fresh window and learns comparable task costs",async t=>{
  const {quotaTracker}=await import("./mission-quota.mjs");
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"deck-quota-"));
  t.after(()=>fs.rm(root,{force:true,recursive:true}));
  const tracker=quotaTracker(root);
  const reset=Math.floor(Date.now()/1000)+600;
  const post=(type,used,resetsAt=reset)=>tracker.claudeEvent({rateLimitType:type,utilization:used,resetsAt});
  post("five_hour",0.25);
  post("seven_day",0.5);
  let cap=await tracker.snapshot(["claude"]);
  assert.equal(cap.providers.claude.left,50);
  for(const used of [.58,.66,.74]) {
    post("seven_day",used);
    cap=await tracker.snapshot(["claude"],cap,[{assignment:{agent:"claude",model:"sonnet"},size:"large"}]);
  }
  assert.equal(cap.providers.claude.rates[0].cost,4);
  post("seven_day",1,reset-700);
  assert.equal((await tracker.snapshot(["claude"])).providers.claude.left,75);
});

test("high load holds launches and healthy samples allow more than seven builders",async()=>{
  const {launchRate,chooseBuilders}=await import("./mission-capacity.mjs");
  const jobs=Array.from({length:16},()=>({state:"waiting",depends:[],size:"medium"}));
  const next=(cpu,pressure)=>chooseBuilders(jobs,{batch:launchRate(cpu,pressure),providers:{codex:{left:95}}},{agent:"codex",model:""});
  assert.deepEqual(next(94,"normal"),[]);
  assert.deepEqual(next(20,"high"),[]);
  assert.equal(next(80,"normal").length,1);
  assert.equal(next(null,"unknown").length,1);
  for(let i=0;i<4;i++) {
    const ids=next(30,"normal");
    assert.equal(ids.length,4);
    for(const id of ids)jobs[id].state="working";
    assert.deepEqual(next(30,"high"),[]);
  }
  assert.equal(jobs.filter(j=>j.state==="working").length,16);
});
