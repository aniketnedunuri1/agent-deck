import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, realpathSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { trustedGit, taskGit, checkout } from "./resident-git.mjs";

export async function fixture(t) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),"deck-repo-")));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const repo={id:123,name:"fixture/example",branch:"main"};
  const git=(...args)=>trustedGit(root,args,{fixture:true});
  const remote=join(root,"remote.git");
  await git("init","-b","main");
  writeFileSync(join(root,"test.txt"),"base");
  await git("add","test.txt");
  await git("commit","-m","initial");
  await git("clone","--bare",root,remote);
  const env={DECK_GIT_ROOT:join(root,"private"),DECK_REPOSITORIES:JSON.stringify([repo]),DECK_HOST_ROUTING:"1"};
  const authorize=async()=>({remote,fixture:true});
  return {root,repo,git,remote,env,authorize};
}

test("one private clone, refreshed independent task branches and retained unpublished files",async t=>{
  const fixtureData=await fixture(t);
  const {root,repo,git,remote}=fixtureData;
  const id=randomUUID();
  const first=await checkout(repo,id,fixtureData);
  assert.equal(first.cached,false);
  writeFileSync(join(first.folder,"test.txt"),"mine");
  writeFileSync(join(root,"test.txt"),"new upstream");
  await git("commit","-am","update");
  await git("push",remote,"main");
  const second=await checkout(repo,randomUUID(),fixtureData);
  assert.ok(second.cached);
  assert.notEqual(second.base,first.base);
  assert.notEqual(first.branch,second.branch);
  assert.equal(readFileSync(join(second.folder,"test.txt"),"utf8"),"new upstream");
  assert.equal(existsSync(join(second.folder,".git")),false);
  assert.equal(await taskGit(first,["status","--porcelain"])," M test.txt");
  const reopened=await checkout(repo,id,fixtureData);
  assert.equal(reopened.base,first.base);
  assert.equal(readFileSync(join(reopened.folder,"test.txt"),"utf8"),"mine");
  await assert.rejects(checkout(repo,id,{...fixtureData,authorize:async()=>{throw Error("revoked");}}),/revoked/);
});

test("worker mounts only the selected checkout and reply scratch, without service credentials",async t=>{
  const {sandboxArgs}=await import("./agent-runner.mjs");
  const data=await fixture(t);
  const [a,b]=await Promise.all([checkout(data.repo,randomUUID(),data),checkout(data.repo,randomUUID(),data)]);
  const image="sha256:"+"a".repeat(64);
  const args=sandboxArgs("codex",["exec"],a.folder,"/tmp/job/reply",{HOME:"/worker",DECK_APP_KEY:"private-key"} ,false,image,"none");
  assert.ok(args.includes(a.folder));
  for (const secret of [a.admin,b.folder,data.env.DECK_GIT_ROOT,"private-key",data.remote]) assert.ok(!args.some(a=>a.includes("src="+secret+",") || a===secret));
  assert.ok(args.includes("--cap-drop=ALL"));
  assert.ok(args.includes("--read-only"));
  const claude=sandboxArgs("claude",[],b.folder,"/tmp/other/reply",{CLAUDE_CODE_OAUTH_TOKEN:"secret"},true,image,"none");
  assert.ok(!claude.includes("secret"));
  assert.ok(claude.includes("type=bind,src="+b.folder+",dst="+b.folder+",readonly"));
});

test("App access is restricted to the reviewed stable identity and scope",async t=>{
  const {generateKeyPairSync}=await import("node:crypto");
  const {github}=await import("./resident-git.mjs");
  const {env,root,repo}=await fixture(t);
  const file=join(root,"fixture-key");
  writeFileSync(file,generateKeyPairSync("rsa",{modulusLength:2048}).privateKey.export({type:"pkcs8",format:"pem"}),{mode:0o600});
  Object.assign(env,{DECK_APP_KEY:file,DECK_APP_CLIENT:"fixture",DECK_APP_INSTALLATION:"42"});
  let id=repo.id;
  const api=async(url,opts)=>{
    assert.equal(opts.redirect,"error");
    if (url.endsWith("/access_tokens")) {
      assert.deepEqual(JSON.parse(opts.body),{repository_ids:[repo.id],permissions:{contents:"read"}});
      return Response.json({token:"fixture",expires_at:new Date(Date.now()+60000)});
    }
    return Response.json({id,full_name:repo.name,default_branch:repo.branch});
  };
  const grant=await github(repo,"read",env,api);
  assert.ok(!grant.remote.includes("fixture@"));
  id++;
  await assert.rejects(github(repo,"read",env,api),/identity/);
});

test("reviewed handoff preserves source and rejects stale changes, secrets and divergent return",async t=>{
  const {runHandoff}=await import("./resident-handoff.mjs");
  const data=await fixture(t);
  const {repo,root,git,remote}=data;
  const folder=join(root,"mac");
  await git("clone",remote,folder);
  const options={...data,fixture:true,local:{folder,files:"write"}};
  const id=randomUUID();
  const op={repo,id,stage:"inspect",branch:"deck/transfer-"+id};
  const file=join(folder,"test.txt");
  writeFileSync(file,"approved");
  writeFileSync(join(folder,"extra.txt"),"untracked");
  const review=await runHandoff(op,options);
  assert.deepEqual(review.files,["extra.txt","test.txt"]);
  writeFileSync(file,"different");
  const publish={...op,stage:"publish",review};
  await assert.rejects(runHandoff(publish,options),/changed/);
  writeFileSync(file,"approved");
  const sent=await runHandoff(publish,options);
  const recovered=await runHandoff({...publish,stage:"recover"},options);
  assert.deepEqual(recovered,sent);
  const prepare={...op,stage:"prepare",commit:sent.commit,ref:op.branch};
  assert.equal((await runHandoff(prepare,data)).commit,sent.commit);
  const cloud=await checkout(repo,id,data);
  assert.equal(readFileSync(join(cloud.folder,"test.txt"),"utf8"),"approved");
  assert.equal(readFileSync(file,"utf8"),"approved");
  await assert.rejects(runHandoff(prepare,options),/local or ignored/);
  writeFileSync(join(folder,".env"),"private");
  await assert.rejects(runHandoff(op,options),/Private/);
  const clean=join(root,"clean");
  await git("clone",remote,clean);
  const back={...options,local:{folder:clean,files:"write"}};
  assert.equal((await runHandoff(prepare,back)).commit,sent.commit);
  assert.equal(readFileSync(join(clean,"test.txt"),"utf8"),"approved");
  writeFileSync(join(clean,"test.txt"),"mine");
  await git("-C",clean,"commit","-am","local");
  await assert.rejects(runHandoff(prepare,back),/fast-forward/);
  assert.equal(readFileSync(join(clean,"test.txt"),"utf8"),"mine");
});
