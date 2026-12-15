// Run with node --conditions=react-server scripts/test-companions.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const load = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

test("project grouping, private XP ledger and evolution", async t => {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "party-test-")));
  const oldHome = process.env.HOME;
  t.after(() => {
    process.env.HOME = oldHome;
    fs.rmSync(temp, { recursive:true, force:true });
  });
  process.env.HOME = temp;
  const bin = path.resolve(__dirname,"../node_modules/.bin/tsc");
  execFileSync(bin, ["--skipLibCheck","--module","commonjs","--target","es2022","--esModuleInterop",
    "--outDir",temp,"src/lib/server/partners.ts"],{cwd:path.resolve(__dirname,"..")});
  fs.symlinkSync(path.resolve(__dirname,"../node_modules"),path.join(temp,"node_modules"));
  const lib = path.join(temp,"server/partners.js");
  const { syncPartners, confirmReward } = load(lib);
  const { stats } = load(path.join(temp,"progression.js"));
  const git = (...args) => execFileSync("git",args,{cwd:temp,stdio:"pipe"});
  git("init","one");
  git("-C","one","-c","user.name=Test","-c","user.email=test@example.invalid","commit","--allow-empty","-m","test");
  git("-C","one","worktree","add","--detach","../linked");
  git("clone","one","two");
  fs.mkdirSync(path.join(temp,"one/src"));
  const session = (folder,agent="codex") => ({key:agent+folder,cwd:path.join(temp,folder),agent});
  const sessions = [session("one"),session("one/src"),session("linked"),session("two"),session("one","claude"),session(".")];
  const file = path.join(temp,"log");
  const event = (turn_id,type="task_complete")=>JSON.stringify({type:"event_msg",payload:{type,turn_id,duration_ms:200}})+"\n";
  fs.writeFileSync(file,event("one")+event("one")+event("bad","turn_aborted")+event("two").slice(0,20));
  Object.assign(sessions[0],{transcript:file,sessionId:"a"});
  Object.assign(sessions[1],{transcript:file,sessionId:"fork"});
  const claude = path.join(temp,"claude");
  fs.writeFileSync(claude,[false,true].map(isSidechain=>JSON.stringify({type:"assistant",isSidechain,message:{id:String(isSidechain),stop_reason:"end_turn"}})).join("\n")+"\n");
  Object.assign(sessions[4],{transcript:claude,sessionId:"b"});
  const {links,dex} = await syncPartners(sessions);
  assert.equal(dex.length,4);
  const ids = sessions.map(s=>links.get(s.key).partnerId);
  assert.equal(ids[0],ids[1]);
  assert.equal(ids[0],ids[2]);
  const partner = dex.find(p=>p.id===ids[0]);
  assert.equal(partner.turns,1);
  assert.equal(dex.find(p=>p.id===ids[4]).turns,1);
  fs.appendFileSync(file,event("two").slice(20));
  const res = await syncPartners(sessions);
  assert.equal(res.dex.find(p=>p.id===ids[0]).turns,2);
  assert(await confirmReward(ids[0],"commit","ABC"));
  await assert.rejects(confirmReward(ids[0],"commit"," abc "),{code:"EEXIST"});
  delete load.cache[lib];
  const restarted = await load(lib).syncPartners([]);
  const after = stats(restarted.dex.find(p=>p.id===ids[0]));
  assert.equal(after.xp,70);
  assert.equal(after.stage,2);
  assert.equal(after.index,stats(partner).index);
  for(const [i,turns] of [0,1,5,20,50,100].entries()) assert.equal(stats({...partner,turns}).stage,i);
  for(const [i,roll] of [599,600,850,950,990,999].entries())
    assert.equal(stats({...partner,id:"aaaaaaa1"+roll.toString(16).padStart(8,"0")}).rarity,i);
});
