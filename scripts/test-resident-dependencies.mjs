import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { prepareDependencies } from "./resident-dependencies.mjs";

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(),"deck-dependencies-")));
  const project = join(root,"project"), dir = join(root,"task");
  const before = process.env;
  process.env = {HOME:root,PATH:before.PATH,NPM_CONFIG_REGISTRY:"https://invalid.example",NODE_AUTH_TOKEN:"test"};
  t.after(()=>{process.env=before;rmSync(root,{recursive:true,force:true});});
  const file = (path,data)=>{
    mkdirSync(dirname(path),{recursive:true});
    writeFileSync(path,typeof data==="string" ? data : JSON.stringify(data));
  };
  const manifest = {name:"fixture",version:"1.0.0",dependencies:{sample:"1.0.0"},
    scripts:{postinstall:"exit 1"}};
  const mod = {version:"1.0.0",integrity:"sha512-"+"A".repeat(86)+"==",
    resolved:"https://registry.npmjs.org/sample/-/sample-1.0.0.tgz"};
  function lock() {
    for (const path of [project,dir]) {
      file(join(path,"package.json"),manifest);
      file(join(path,"package-lock.json"),{lockfileVersion:3,packages:{"":manifest,"node_modules/sample":mod}});
    }
  }
  lock();
  function installed() {
    const source = join(project,"node_modules");
    file(join(source,".package-lock.json"),{lockfileVersion:3,packages:{"node_modules/sample":mod}});
    file(join(source,"sample/package.json"),{name:"sample",version:"1.0.0"});
    file(join(source,"sample/cli.js"),"original");
    file(join(source,".cache/temp"),"ignored");
    mkdirSync(join(source,".bin"));
    symlinkSync("../sample/cli.js",join(source,".bin/sample"));
    return source;
  }
  const controller = new AbortController();
  const activity = [];
  const run = extra=>prepareDependencies({dir,project,node:process.execPath,signal:controller.signal,
    verifyLaunch(){},onActivity:line=>activity.push(line),...extra});
  return {root,project,dir,file,mod,lock,installed,controller,activity,run,target:join(dir,"node_modules")};
}

test("locked modules are copied, including relative bins, without caches, shared writes or replacement",async t=>{
  const {installed,target,run,mod,lock} = fixture(t);
  const source = installed();
  assert.match(await run(),/Copied/);
  assert.equal(realpathSync(join(target,".bin/sample")),join(target,"sample/cli.js"));
  assert.ok(!existsSync(join(target,".cache")));
  writeFileSync(join(target,"sample/cli.js"),"task");
  assert.equal(readFileSync(join(source,"sample/cli.js"),"utf8"),"original");
  assert.match(await run(),/Reusing/);
  mod.version="2.0.0";
  lock();
  assert.match(await run(),/preserved/);
  assert.equal(readFileSync(join(target,"sample/cli.js"),"utf8"),"task");
});

test("setup never follows escaping links, edits an existing directory or publishes after revocation",async t=>{
  const {project,dir,root,installed,run,target,file} = fixture(t);
  const source = installed();
  symlinkSync("../../package.json",join(source,"sample/escape"));
  assert.match(await run(),/unavailable/);
  assert.ok(!existsSync(target));
  rmSync(join(source,"sample/escape"));
  await assert.rejects(run({dir:project}),/separate/);
  let checks=0;
  await assert.rejects(run({verifyLaunch(){if (++checks>1) throw Error("Revoked");}}),/Revoked/);
  assert.ok(!existsSync(target));
  await assert.rejects(run({onActivity(){file(join(dir,"package.json"),{});}}),/changed/);
  assert.ok(!existsSync(target));
  assert.ok(!readdirSync(root).some(name=>name.startsWith(".deps-")));
  symlinkSync(source,target);
  await assert.rejects(run(),/local directory/);
});

test("aborts, unsupported locks and extra module directories preserve existing state",async t=>{
  const {controller,installed,mod,lock,run,target,file,root} = fixture(t);
  installed();
  mod.resolved="git+https://example.invalid/sample.git";
  lock();
  assert.match(await run(),/skipped/);
  mod.resolved="https://registry.npmjs.org/sample/-/sample-1.0.0.tgz";
  lock();
  file(join(target,"custom"),"preserve");
  assert.match(await run(),/preserved/);
  assert.equal(readFileSync(join(target,"custom"),"utf8"),"preserve");
  rmSync(target,{recursive:true});
  await assert.rejects(run({onActivity:()=>controller.abort()}),{name:"AbortError"});
  assert.ok(!existsSync(target));
  assert.ok(!readdirSync(root).some(name=>name.startsWith(".deps-")));
});

test("offline npm restores a disposable cached tarball without project config or lifecycle scripts",async t=>{
  const {root,dir,mod,lock,file,target,run} = fixture(t);
  if (!existsSync(join(dirname(process.execPath),"../lib/node_modules/npm/bin/npm-cli.js"))) return t.skip("No colocated npm");
  const pkg = {name:"sample",version:"1.0.0",scripts:{postinstall:"exit 1"}};
  file(join(root,"package/package.json"),pkg);
  const archive = execFileSync("tar",["-czf","-","package"],{cwd:root});
  const digest = createHash("sha512").update(archive).digest();
  const hex = digest.toString("hex");
  const blob = join(root,".npm/_cacache/content-v2/sha512",hex.slice(0,2),hex.slice(2,4),hex.slice(4));
  mkdirSync(dirname(blob),{recursive:true});
  writeFileSync(blob,archive);
  mod.integrity="sha512-"+digest.toString("base64");
  mod.hasInstallScript=true;
  lock();
  file(join(dir,".npmrc"),"offline=false\nregistry=https://invalid.example\n");
  assert.match(await run(),/Installed offline/);
  assert.deepEqual(JSON.parse(readFileSync(join(target,"sample/package.json"))),pkg);
});

test("Deck resolves its locked peers offline without cached metadata or legacy peer mode",async t=>{
  const {root,dir,file,run,target} = fixture(t);
  const pkg = JSON.parse(readFileSync(new URL("../package.json",import.meta.url)));
  const lock = readFileSync(new URL("../package-lock.json",import.meta.url),"utf8");
  file(join(dir,"package.json"),pkg);
  file(join(dir,"package-lock.json"),lock);
  // Existing empty modules exercise the setup guard without copying real packages.
  mkdirSync(target);
  assert.match(await run(),/preserved/);
  execFileSync("npm",["ci","--dry-run","--offline","--strict-peer-deps","--no-legacy-peer-deps",
    "--ignore-scripts","--no-audit","--no-fund","--cache="+join(root,"empty-cache")],{cwd:dir});
  file(join(dir,"package.json"),{...pkg,overrides:{...pkg.overrides,other:"file:../other"}});
  assert.match(await run(),/skipped/);
});
