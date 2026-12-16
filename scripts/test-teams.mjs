// Exercise the packaged server and detached worker with local stand-in CLIs.
import { createServer } from "node:http";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";

test("team build, handoff, approval, retry and cancellation", async t => {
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
const fs = require('node:fs');
const args = process.argv.slice(2);
const input = fs.readFileSync(0,"utf8");
const review = input.startsWith("Independently review");
const log = role => fs.appendFileSync("calls", role+"\\n");
log(review?"review":"build");
if (review && !input.includes("Builder report:\\nBuilt sample")) process.exit(3);
if (review && !args.includes("read-only") && !args.includes("Read,Glob,Grep")) process.exit(4);
if (!review && input.includes("broken")) process.exit(5);
if (review && input.includes("retry") && !fs.existsSync("again")) process.exit(6);
let result = review ? "Reviewed sample" : "Built sample";
if(input.includes("qa-flow")) {
  if(review) result="VERDICT: PASS";
  else {
    const fence=String.fromCharCode(96).repeat(3);
    result+="\\n"+fence+'deck-browser\\n{"path":"/sample","steps":[{"click":"button"},{"expect":"#result"}]}\\n'+fence;
    fs.writeFileSync("logic.test.js","require('node:test')('addition',()=>require('node:assert').equal(1+1,"+(input.includes("fail-once")&&!input.includes("Fix the verified")?3:2)+"))");
  }
}
if (input.includes("slow")) setTimeout(()=>{},60000);
else if (args.includes("--output-last-message")) fs.writeFileSync(args[args.indexOf("--output-last-message")+1],result);
else console.log(JSON.stringify({result}));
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
      if (port) {clearTimeout(timeout);resolve("http://127.0.0.1:"+port+"/api/teams");}
    });
  });
  const headers={"x-agent-deck":"1","content-type":"application/json"};
  const post=async body=>{
    const r=await fetch(url,{method:"POST",headers,body:JSON.stringify(body)});
    const json=await r.json();
    assert.equal(r.status,200,json.error);
    return json.task;
  };
  const start = (prompt,swap=false)=>post({action:"start",prompt,cwd:project,builder:swap?"claude":"codex",reviewer:swap?"codex":"claude"});
  async function until(id,status) {
    let task;
    for(let i=0;i<450;i++) {
      task=(await (await fetch(url+"?id="+id,{headers})).json()).task;
      if(task.status===status) return task;
      if(task.status==="failed") break;
      await wait(80);
    }
    assert.fail(JSON.stringify(task));
  }
  assert.equal((await fetch(url)).status,403);
  assert.equal((await fetch(url,{method:"POST",headers,body:JSON.stringify({action:"start",builder:"bad"})})).status,400);
  const first=await start("normal");
  assert.equal((await until(first.id,"ready")).review,"Reviewed sample");
  await post({action:"approve",id:first.id});
  await until(first.id,"approved");
  const bad=await start("broken");
  assert.equal((await until(bad.id,"failed")).build,undefined);
  const retry=await start("retry",true);
  assert.equal((await until(retry.id,"failed")).build,"Built sample");
  await fs.writeFile(path.join(project,"again"),"");
  const next=await post({action:"retry",id:retry.id});
  await until(next.id,"ready");
  assert.equal(await fs.readFile(path.join(project,"calls"),"utf8"),"build\nreview\nbuild\nbuild\nreview\nreview\n");
  const revision=await post({action:"revise",id:next.id,feedback:"Add tests"});
  assert.equal((await until(revision.id,"ready")).feedback,"Add tests");
  await until(next.id,"revised");
  const slow=await start("slow");
  await until(slow.id,"building");
  await post({action:"stop",id:slow.id});
  await until(slow.id,"cancelled");

  const previewServer=createServer((req,res)=>{
    if(req.url!=="/sample") res.statusCode=404;
    res.setHeader("Content-Type","text/html");
    res.end('<meta name="viewport" content="width=device-width"><button onclick="document.querySelector(\'#result\').hidden=false">Show</button><p id="result" hidden>OK</p>');
  });
  await new Promise(resolve=>previewServer.listen(0,"127.0.0.1",resolve));
  t.after(()=>previewServer.close());
  const preview="http://127.0.0.1:"+previewServer.address().port;
  const options={action:"start",builder:"codex",reviewer:"claude",cwd:project,prompt:"qa-flow checkout",preview};
  for(const invalid of [{mode:"unknown"},{preview:"https://example.com"}]) {
    const r=await fetch(url,{method:"POST",headers,body:JSON.stringify({...options,...invalid})});
    assert.equal(r.status,400);
  }
  await fs.writeFile(path.join(project,"package.json"),JSON.stringify({scripts:{
    test:"node --test",build:"node --check logic.test.js",lint:"node --check logic.test.js",typecheck:"node --check logic.test.js"
  }}));
  const full=await until((await post(options)).id,"ready");
  assert.equal(full.resolvedMode,"full");
  assert.equal(full.verdict,"Checks passed",JSON.stringify(full.checks));
  assert.deepEqual(full.checks.map(c=>c.name),["Test files changed","Tests","Build","Lint","Type check","Desktop","Mobile"]);
  for(const shot of ["desktop.png","mobile.png","bad.png"]) {
    const r=await fetch(url+"?id="+full.id+"&shot="+shot,{headers});
    assert.equal(r.status,shot==="bad.png"?404:200);
    if(r.ok) assert.equal(Buffer.from(await r.arrayBuffer()).toString("ascii",1,4),"PNG");
  }
  const skipped=await until((await post({...options,prompt:"fix layout",preview:preview+"/sample"})).id,"ready");
  assert.equal(skipped.verdict,"Incomplete");
  assert.equal(skipped.checks.at(-1).name,"Interaction");
  await fs.unlink(path.join(project,"logic.test.js"));
  const fixed=await until((await post({...options,prompt:"qa-flow fail-once",autoFix:true})).id,"ready");
  assert.equal(fixed.firstPass?.checks[1].status,"failed",JSON.stringify(fixed));
  assert.equal(fixed.verdict,"Checks passed",JSON.stringify(fixed.checks));
  const code=await until((await post({...options,prompt:"qa-flow docs"})).id,"ready");
  assert.equal(code.verdict,"Review only");
  assert.deepEqual(code.checks,[]);
});
