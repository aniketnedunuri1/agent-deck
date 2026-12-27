import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { verifyWorkspace } from "./resident-verification.mjs";

function fixture(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(),"deck-verify-")));
  const cwd = join(home,"task");
  const previous = process.env;
  process.env = {HOME:home, PATH:previous.PATH, DOCKER_HOST:"tcp://invalid:1234", NODE_AUTH_TOKEN:"unsafe"};
  t.after(()=>{ process.env=previous; rmSync(home,{recursive:true,force:true}); });
  const file = (name,data)=>{
    const path = join(cwd,name);
    mkdirSync(dirname(path),{recursive:true});
    writeFileSync(path,typeof data === "string" ? data : JSON.stringify(data));
  };
  const pkg = {name:"sample",version:"1.0.0",scripts:{test:"echo untrusted",build:"echo build"}};
  const packages = {"":pkg};
  const lock = ()=>file("package-lock.json",{lockfileVersion:3,packages});
  const tar = "fixture tarball";
  const dep = {resolved:"https://registry.npmjs.org/typescript/-/typescript-5.9.0.tgz",
    integrity:"sha512-"+createHash("sha512").update(tar).digest("base64"), version:"5.9.0"};
  const addDependency = ()=>{
    packages["node_modules/typescript"] = dep;
    file("tsconfig.json",{});
    lock();
  };
  const controller = new AbortController();
  const calls = [], downloads = [], staged = [], progress = [];
  let respond = ()=>({code:0,output:"ok"});
  file("package.json",pkg);
  lock();
  async function run(args,{input,signal}) {
    signal.throwIfAborted();
    calls.push(args);
    if (input) for await (const record of input) staged.push(JSON.parse(record));
    return respond(args);
  }
  const request = async (url,options)=>{
    downloads.push({url,options});
    return new Response(tar);
  };
  const verify = (internet=false)=>verifyWorkspace({cwd,signal:controller.signal,internet,onProgress:p=>progress.push(p)}, {run,request});
  return {cwd,file,addDependency,lock,dep,calls,downloads,staged,verify,progress,controller,tar,setResponse:fn=>{respond=fn;}};
}

test("verification copies source without credentials, git metadata or dependencies and runs fixed checks offline",async t=>{
  const {cwd,file,calls,staged,verify,downloads,progress} = fixture(t);
  file("src/index.js","ordinary worktree source");
  for (const name of [".env.local",".git/config",".github/key.pem",".codex/config.toml","node_modules/a/one",".npmrc","config/credentials.json","auth.json"])
    file(name,"private");
  const result = await verify();
  assert.equal(result.status,"passed");
  assert.equal(downloads.length,0);
  const [launch,stage,install,test,build,remove] = calls;
  for (const flag of ["--network=none","--pull=never","--user=1000:1000","--cap-drop=ALL","--read-only","--security-opt=no-new-privileges","--rm","node:24-bookworm"])
    assert.ok(launch.includes(flag));
  assert.ok(!launch.some(s=>s.includes("mount") || s.includes("volume") || s.includes("unsafe") || s.includes(cwd)));
  assert.deepEqual(stage.slice(0,2),["exec","-i"]);
  assert.deepEqual(staged.map(([path])=>path).sort(),["work/package-lock.json","work/package.json","work/src/index.js"]);
  assert.equal(Buffer.from(staged.find(([path])=>path.endsWith("index.js"))[3],"base64").toString(),"ordinary worktree source");
  assert.ok(install.includes("--offline") && install.includes("--ignore-scripts"));
  assert.deepEqual(test.slice(-2),["npm","test"]);
  assert.deepEqual(build.slice(-4),["npm","run","build","--if-present"]);
  assert.deepEqual(remove,["rm","--force",launch[launch.indexOf("--name")+1]]);
  assert.ok(progress.includes("Isolated verification · npm test"));
  assert.equal(readFileSync(join(cwd,"src/index.js"),"utf8"),"ordinary worktree source");
});

test("missing npm cache blocks offline, opt-in stages only verified tarballs and runs TypeScript",async t=>{
  const {calls,addDependency,dep,staged,verify,downloads,tar} = fixture(t);
  addDependency();
  assert.equal((await verify()).status,"blocked");
  assert.equal(downloads.length,0);
  assert.equal(calls.at(-1)[0],"rm");
  assert.equal((await verify(true)).status,"passed");
  assert.equal(downloads.length,1);
  assert.equal(downloads[0].url,dep.resolved);
  assert.equal(downloads[0].options.credentials,"omit");
  assert.equal(downloads[0].options.redirect,"error");
  assert.ok(calls.at(-2).includes("--noEmit"));
  const cache = staged.find(([name])=>name.startsWith("cache/_cacache/content-v2/sha512/"));
  assert.equal(Buffer.from(cache[3],"base64").toString(),tar);
});

test("verified worker cache is reused offline without exporting other blobs",async t=>{
  const {file,addDependency,verify,downloads,dep,tar,staged} = fixture(t);
  addDependency();
  const hash = Buffer.from(dep.integrity.slice(7),"base64").toString("hex");
  const path = join("../.npm/_cacache/content-v2/sha512",hash.slice(0,2),hash.slice(2,4),hash.slice(4));
  file(path,tar);
  file(path+".other","never share");
  assert.equal((await verify()).status,"passed");
  assert.equal(downloads.length,0);
  assert.equal(staged.filter(([path])=>path.startsWith("cache/")).length,1);
});

test("rejects local, private and malformed package sources and mismatched integrity",async t=>{
  const {calls,addDependency,dep,verify,downloads} = fixture(t);
  const valid = dep.resolved;
  for (const url of ["file:../../.ssh","https://127.0.0.1/one.tgz","https://registry.npmjs.org.attacker.invalid/one/-/one.tgz",valid+"?secret","https://registry.npmjs.org/../-/one.tgz"]) {
    dep.resolved = url;
    addDependency();
    assert.equal((await verify(true)).status,"blocked");
  }
  assert.equal(calls.length,0);
  assert.equal(downloads.length,0);
  dep.resolved=valid;
  dep.integrity="sha512-"+"A".repeat(86)+"==";
  addDependency();
  assert.match((await verify(true)).summary,/integrity/);
  assert.equal(calls.at(-1)[0],"rm");
  assert.ok(!calls.some(args=>args.includes("ci")));
});

test("rejects symlinks, hardlinks and missing test scripts before starting Docker",async t=>{
  const {calls,cwd,file,verify} = fixture(t);
  file("../outside","forbidden");
  symlinkSync(join(cwd,"../outside"),join(cwd,"link"));
  assert.equal((await verify()).status,"blocked");
  rmSync(join(cwd,"link"));
  linkSync(join(cwd,"../outside"),join(cwd,"hard"));
  assert.equal((await verify()).status,"blocked");
  rmSync(join(cwd,"hard"));
  file("package.json",{});
  assert.equal((await verify()).status,"blocked");
  assert.equal(calls.length,0);
});

test("fails at the first bad check and returns bounded, sanitized failure evidence",async t=>{
  const {calls,verify,setResponse} = fixture(t);
  setResponse(args=>args.includes("test") ? {code:1,output:"x".repeat(10000)+"\nfailed\nBearer private\napi_key=secret\n\x1b[32mexit"} : {code:0,output:""});
  const result = await verify();
  assert.equal(result.status,"failed");
  assert.match(result.summary,/npm test failed/);
  assert.match(result.output,/failed/);
  assert.doesNotMatch(result.output,/private|secret|\x1b/);
  assert.ok(result.output.length<=6000);
  assert.ok(!calls.some(args=>args.includes("build")));
  assert.equal(calls.at(-1)[0],"rm");
});

test("cancellation clears the temporary container even if the active signal aborted",async t=>{
  const {calls,verify,controller,setResponse} = fixture(t);
  setResponse(args=>{
    if (args.includes("test")) controller.abort();
    return {code:0,output:""};
  });
  const result = await verify();
  assert.equal(result.status,"blocked");
  assert.match(result.summary,/cancelled/);
  assert.equal(calls.at(-1)[0],"rm");
  assert.ok(!calls.some(args=>args.includes("build")));
});

test("missing Docker and unconfirmed cleanup never pass or fall back to host execution",async t=>{
  const {calls,verify,setResponse} = fixture(t);
  setResponse(()=>{throw Error("private host path");});
  const result = await verify();
  assert.equal(result.status,"blocked");
  assert.match(result.summary,/Docker/);
  assert.doesNotMatch(result.summary,/private host/);
  assert.equal(calls.length,1);
  setResponse(args=>({code:args[0]==="rm"?1:0,output:""}));
  const removed = await verify();
  assert.equal(removed.status,"blocked");
  assert.match(removed.summary,/cleanup/);
});

test("real offline npm ci consumes the staged tarball with no host caches or install scripts", async t=>{
  const {cwd,file} = fixture(t);
  const stage = join(cwd,"..","sandbox");
  mkdirSync(stage);
  const env = {
    PATH:dirname(process.execPath)+":/usr/bin:/bin",
    HOME:join(stage,"home"),TMPDIR:stage,npm_config_cache:join(stage,"cache"),
    npm_config_userconfig:"/dev/null",npm_config_globalconfig:join(stage,"empty"),
    npm_config_offline:"true",GIT_ALLOW_PROTOCOL:"",
  };
  const pkg = {name:"fixture",version:"1.0.0",dependencies:{sample:"1.0.0"},scripts:{test:"exit 1"}};
  file("package.json",pkg);
  file("../package/package.json",{name:"sample",version:"1.0.0",scripts:{postinstall:"exit 1"}});
  const archive = execFileSync("tar",["-czf","-","package"],{cwd:dirname(cwd),env});
  const dep = {version:"1.0.0",resolved:"https://registry.npmjs.org/sample/-/sample-1.0.0.tgz",
    integrity:"sha512-"+createHash("sha512").update(archive).digest("base64")};
  file("package-lock.json",{name:pkg.name,version:pkg.version,lockfileVersion:3,requires:true,packages:{"":pkg,"node_modules/sample":dep}});
  file("src/large.js","a".repeat(140000));
  const run = async(args,{input})=>{
    // Execute only the fixed receiver and offline install in a disposable home.
    // No test/build scripts from the fixture or Docker commands run on the host.
    if (input) {
      let records = "";
      for await(const record of input) records += record;
      execFileSync(process.execPath,["-e",args.at(-1)],{input:records,env,cwd:stage});
    } else if (args.includes("ci")) {
      execFileSync("npm",["ci","--offline","--ignore-scripts","--no-audit","--no-fund","--include=dev"],{cwd:join(stage,"work"),env});
    }
    return {code:0,output:""};
  };
  const result = await verifyWorkspace({cwd,internet:true},{run,request:async()=>new Response(archive)});
  assert.equal(result.status,"passed",result.summary);
  assert.equal(JSON.parse(readFileSync(join(stage,"work/node_modules/sample/package.json"))).version,"1.0.0");
  assert.equal(readFileSync(join(stage,"work/src/large.js")).length,140000);
});

test("browser scripts run inside the offline Chromium image with no host browser access",async t=>{
  const {file,calls,verify,setResponse}=fixture(t);
  file("package.json",{scripts:{test:"node --test","test:browser":"node browser.mjs"}});
  setResponse(args=>args.includes("test:browser") ? {code:1,output:"No usable sandbox!"} : {code:0,output:"ok"});
  const result=await verify();
  assert.equal(result.status,"blocked");
  assert.ok(calls[0].includes("agent-deck-checks:node24-chromium"));
  assert.ok(calls[0].includes("--network=none"));
  assert.ok(calls[0].includes("CHROME_BIN=/usr/bin/chromium"));
  assert.deepEqual(calls.at(-2).slice(-3),["npm","run","test:browser"]);
  assert.ok(!calls.flat().some(arg=>arg.includes("--no-sandbox")));
});

test("an offline peer conflict points to project dependencies and stops before tests",async t=>{
  const {calls,verify,setResponse} = fixture(t);
  setResponse(args=>args.includes("ci")
    ? {code:1,output:"npm warn ERESOLVE overriding peer dependency\nnpm error code ENOTCACHED"}
    : {code:0,output:""});
  const result = await verify();
  assert.equal(result.status,"blocked");
  assert.match(result.summary,/conflicting dependency versions/);
  assert.ok(!calls.some(args=>args.includes("test")));
});
