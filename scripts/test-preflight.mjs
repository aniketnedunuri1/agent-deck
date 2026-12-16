import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { missionPreflight, environmentNotice } from "./verification.mjs";

const git=(cwd,...args)=>execFileSync("git",["-c","core.hooksPath=/dev/null",...args],{cwd,encoding:"utf8",stdio:"pipe"}).trim();

async function fixture(t,pkg,lock) {
  const cwd=await mkdtemp(path.join(tmpdir(),"deck baseline "));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  git(cwd,"init");
  await writeFile(path.join(cwd,"package.json"),JSON.stringify(pkg));
  if(lock)await writeFile(path.join(cwd,"package-lock.json"),JSON.stringify(lock));
  git(cwd,"add",".");
  git(cwd,"-c","commit.gpgsign=false","-c","user.name=Test","-c","user.email=test@localhost","commit","-m","base");
  return {cwd,workspace:path.join(cwd,"combined"),preflight:true,installBuilders:true,resolvedMode:"full",base:git(cwd,"rev-parse","HEAD")};
}

test("isolates baseline failures, records build and type checks once, suppresses install hooks",async t=>{
  const m=await fixture(t,{scripts:{postinstall:"exit 1",test:"exit 1",build:"exit 0",typecheck:"exit 0"}},{lockfileVersion:3,packages:{"":{}}});
  const logs=[];
  await missionPreflight(m,git,()=>false,s=>logs.push(s));
  assert.match(m.preflightResult,/Install dependencies passed · Tests failed · Build passed · Lint skipped · Type check passed/);
  assert.deepEqual((await readdir(m.cwd)).filter(f=>f.startsWith("baseline-")),[]);
  await missionPreflight(m,assert.fail,()=>false,assert.fail);
  assert.ok(logs.some(s=>s.includes("Tests\nfailed")));
});

test("an incomplete locked install blocks dispatch and remains retryable",async t=>{
  const m=await fixture(t,{devDependencies:{typescript:"file:./missing"}},{lockfileVersion:3,packages:{"":{}}});
  await assert.rejects(missionPreflight(m,git,()=>false,()=>{}),/Baseline npm ci failed|Missing TypeScript/);
  assert.equal(m.preflightResult,undefined);
  m.installBuilders=false;
  await missionPreflight(m,git,()=>false,()=>{});
  assert.match(m.preflightResult,/Baseline checks skipped/);
});

test("legacy, code-only and cancelled missions never run project scripts",async t=>{
  for(const m of [{},{preflight:true,resolvedMode:"code"}])
    await missionPreflight(m,assert.fail,()=>false,assert.fail);
  const m=await fixture(t,{scripts:{test:"exit 1"}});
  await assert.rejects(missionPreflight(m,git,()=>true,()=>{}),/Stopped/);
  assert.equal(m.preflightResult,undefined);
  await writeFile(path.join(m.cwd,".env.example"),"DECK_TEST_EXAMPLE_MISSING=neverprint\n");
  const notice=await environmentNotice(m.cwd);
  assert.match(notice,/1 example/);
  assert.doesNotMatch(notice,/DECK_TEST|neverprint/);
});
