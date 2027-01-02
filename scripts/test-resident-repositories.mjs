import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, realpathSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { observeCheckout, trustedGit, taskGit, checkout } from "./resident-git.mjs";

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

test("worker selects the approved owner’s App and never falls back across accounts",async t=>{
  const {generateKeyPairSync,verify}=await import("node:crypto");
  const {github}=await import("./resident-git.mjs");
  const {root,repo,env}=await fixture(t);
  const other={id:456,name:"Company/example",branch:"main"};
  const pairs=[repo,other].map(()=>generateKeyPairSync("rsa",{modulusLength:2048}));
  const apps=[repo,other].map((r,i)=>{
    const key=join(root,"key-"+i);
    writeFileSync(key,pairs[i].privateKey.export({type:"pkcs8",format:"pem"}),{mode:0o600});
    return {owner:r.name.split("/")[0].toLowerCase(),key,client:"client-"+i,installation:String(41+i)};
  });
  Object.assign(env,{DECK_REPOSITORIES:JSON.stringify([repo,other]),DECK_GITHUB_APPS:JSON.stringify(apps),
    DECK_APP_KEY:apps[0].key,DECK_APP_CLIENT:apps[0].client,DECK_APP_INSTALLATION:"41",DECK_PUBLISH_REPOSITORIES:"456"});
  for (const [i,r] of [repo,other].entries()) {
    const request=async(url,opts)=>{
      if (opts.method==="POST") {
        assert.equal(url,"https://api.github.com/app/installations/"+apps[i].installation+"/access_tokens");
        const [header,payload,signature]=opts.headers.Authorization.slice(7).split(".");
        assert.equal(JSON.parse(Buffer.from(payload,"base64url")).iss,apps[i].client);
        assert.ok(verify("RSA-SHA256",Buffer.from(header+"."+payload),pairs[i].publicKey,Buffer.from(signature,"base64url")));
        assert.deepEqual(JSON.parse(opts.body),{repository_ids:[r.id],permissions:{contents:i?"write":"read"}});
        return Response.json({token:"fixture",expires_at:new Date(Date.now()+60000)});
      }
      return Response.json({id:r.id,full_name:r.name,default_branch:r.branch});
    };
    await github({...r,installation:"999"},i?"push":"read",env,request);
  }
  const unexpected=()=>assert.fail("No network request expected");
  await assert.rejects(github(repo,"push",env,unexpected),/publishing grant/);
  await assert.rejects(github({...other,name:repo.name},"read",env,unexpected),/access changed/);
  env.DECK_GITHUB_APPS=JSON.stringify([apps[1]]);
  await assert.rejects(github(repo,"read",env,unexpected),/repository owner/);
  for (const invalid of ["bad","[]",JSON.stringify([...apps,{...apps[1],owner:"COMPANY"}]),
    JSON.stringify([{...apps[0],key:"relative"}]),JSON.stringify([{...apps[0],installation:"bad"}])]) {
    await assert.rejects(github(repo,"read",{...env,DECK_GITHUB_APPS:invalid},unexpected),/configuration/);
  }
  env.DECK_GITHUB_APPS=JSON.stringify([apps[0],{...apps[1],key:join(env.DECK_GIT_ROOT,"key")}]);
  await assert.rejects(checkout(repo,randomUUID(),{env,authorize:unexpected}),/Separate Git storage/);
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
  await assert.rejects(runHandoff(prepare,options),/overlap local/);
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

test("Mac return keeps unrelated edits, index, ignored and untracked files and protects incoming paths",async t=>{
  const {runHandoff}=await import("./resident-handoff.mjs");
  const data=await fixture(t);
  const {root,repo,git,remote}=data;
  const folder=join(root,"mac");
  const mac=(...args)=>git("-C",folder,...args);
  const write=(name,text)=>writeFileSync(join(folder,name),text);
  const read=name=>readFileSync(join(folder,name),"utf8");
  writeFileSync(join(root,".gitignore"),"*.cache\n");
  await git("add",".gitignore");
  await git("commit","-m","ignore caches");
  await git("push",remote,"main");
  await git("clone",remote,folder);
  const options={...data,fixture:true,local:{folder,files:"write"}};
  const op={repo,stage:"prepare",ref:"main"};
  const before=await mac("rev-parse","HEAD");
  write("test.txt","staged");
  await mac("add","test.txt");
  write("test.txt","local");
  write("mine.cache","ignored");
  write("notes","private");
  await mac("config","merge.autoStash","true");
  assert.equal((await runHandoff(op,options)).commit,before);
  writeFileSync(join(root,"new.cache"),"published");
  writeFileSync(join(root,"new.txt"),"published");
  await git("add","-f","new.cache","new.txt");
  await git("commit","-m","incoming");
  await git("push",remote,"main");
  for (const name of ["new.cache","new.txt"]) {
    write(name,"mine");
    await assert.rejects(runHandoff(op,options),/overlap local/);
    assert.equal(read(name),"mine");
    assert.equal(await mac("rev-parse","HEAD"),before);
    rmSync(join(folder,name));
  }
  await assert.rejects(runHandoff(op,{...options,local:{folder,files:"read"}}),/fast-forward/);
  await mac("switch","--detach");
  await assert.rejects(runHandoff(op,options),/fast-forward/);
  await mac("switch","-c","feature/local");
  assert.equal((await runHandoff(op,options)).commit,await git("rev-parse","HEAD"));
  assert.equal(await mac("branch","--show-current"),"feature/local");
  assert.equal(await mac("rev-parse","main"),before);
  assert.equal(read("new.cache"),"published");
  assert.equal(read("mine.cache"),"ignored");
  assert.equal(read("notes"),"private");
  assert.equal(read("test.txt"),"local");
  assert.equal(await mac("show",":test.txt"),"staged");
  rmSync(join(folder,"new.txt"));
  writeFileSync(join(root,"new.txt"),"next");
  await git("commit","-am","changed");
  await git("push",remote,"main");
  await assert.rejects(runHandoff(op,options),/overlap local/);
  assert.equal(existsSync(join(folder,"new.txt")),false);
});

for (const mac of [true,false]) test("reviewed delivery from "+(mac?"Mac":"Cloud")+" checks scope, remote tip and uncertain push",async t=>{
  const {publish}=await import("./resident-publish.mjs");
  const {runHandoff}=await import("./resident-handoff.mjs");
  const data=await fixture(t);
  const {repo,env,root,git,remote}=data;
  const id=randomUUID(),workspaceId=randomUUID();
  const folder=mac?join(root,"mac"):(await checkout(repo,workspaceId,data)).folder;
  if (mac) await git("clone",remote,folder);
  const options=mac?{...data,fixture:true,local:{folder,files:"write"}}:data;
  writeFileSync(join(folder,"test.txt"),"reviewed");
  const op={repo,id,workspaceId,taskId:workspaceId,branch:"deck/review-"+id,delivery:true,stage:"inspect"};
  op.review=await runHandoff(op,options);
  assert.ok(op.review.diff.includes("+reviewed"));
  const act=(action,extra={})=>publish({...op,action},{...options,...extra});
  await assert.rejects(act("commit"),/Publishing/);
  env.DECK_PUBLISH_REPOSITORIES=String(repo.id);
  env.DECK_GIT_AUTHOR="123+developer";
  op.commit=(await act("commit")).commit;
  await assert.rejects(act("main"),/pull request/);
  await assert.rejects(act("push",{authorize:async()=>{throw Error("revoked");}}),/revoked/);
  writeFileSync(join(folder,"test.txt"),"stale");
  await assert.rejects(act("push"),/changed/);
  writeFileSync(join(folder,"test.txt"),"reviewed");
  await act("push");
  await assert.rejects(act("push"),/destination/);
  assert.equal((await act("verify")).commit,op.commit);
  assert.equal(await git("--git-dir="+remote,"rev-parse",op.branch),op.commit);
  assert.equal(await git("--git-dir="+remote,"show","-s","--format=%an %ae %cn",op.commit),
    mac?"Agent Deck deck@localhost Agent Deck":"developer 123+developer@users.noreply.github.com Agent Deck");
  assert.equal(await git("--git-dir="+remote,"rev-parse","main"),op.review.remote);
  const pr={head:{sha:op.commit,ref:op.branch,repo},base:{ref:"main",repo,sha:op.review.remote},state:"open",
    mergeable:true,mergeable_state:"clean",number:13};
  let passing=false,merges=0;
  const api=async(endpoint,method,body)=>{
    if (endpoint.startsWith("/pulls?")) return [];
    if (endpoint==="/pulls" || endpoint==="/pulls/13") return pr;
    if (endpoint.endsWith("/check-runs?per_page=100")) return {total_count:1,check_runs:[{name:"CI",conclusion:passing?"success":"failure"}]};
    if (endpoint.endsWith("/status")) return {total_count:0};
    assert.equal(endpoint,"/pulls/13/merge");
    assert.equal(method,"PUT");assert.equal(body.sha,op.commit);merges++;
    return {merged:true,sha:"a".repeat(40)};
  };
  const service={authorize:async()=>({remote,fixture:true,api})};
  op.number=(await act("pr",service)).number;
  assert.equal((await act("checks",service)).ready,false);
  op.ready=true;
  await assert.rejects(act("merge",service),/checks/);
  assert.equal(merges,0);
  passing=true;
  assert.equal((await act("checks",service)).ready,true);
  await act("merge",service);
  assert.equal(merges,1);
  writeFileSync(join(root,"test.txt"),"new");
  await git("commit","-am","external update");await git("push",remote,"main");
  await assert.rejects(act("merge",service),/changed/);
});

test("direct main requires typed consent and rejects a protected or stale destination",async t=>{
  const {publish}=await import("./resident-publish.mjs");
  const {runHandoff}=await import("./resident-handoff.mjs");
  const data=await fixture(t);
  const {repo,env,git,remote}=data;
  env.DECK_MAIN_REPOSITORIES=env.DECK_PUBLISH_REPOSITORIES=String(repo.id);
  const id=randomUUID();
  const task=await checkout(repo,id,data);
  writeFileSync(join(task.folder,"test.txt"),"main change");
  const op={id,repo,workspaceId:id,taskId:id,delivery:true,stage:"inspect",branch:"deck/review-"+id};
  op.review=await runHandoff(op,data);
  op.commit=(await publish({...op,action:"commit"},data)).commit;
  let protectedBranch=true;
  const authorize=async()=>({remote,fixture:true,api:async()=>({protected:protectedBranch,commit:{sha:op.review.remote}})});
  op.action="main";
  await assert.rejects(publish(op,{...data,authorize}),/destination/);
  op.confirmation="push main";
  await assert.rejects(publish(op,{...data,authorize}),/protected/);
  protectedBranch=false;
  await publish(op,{...data,authorize});
  assert.equal(await git("--git-dir="+remote,"rev-parse","main"),op.commit);
  await assert.rejects(publish(op,{...data,authorize}),/changed/);
});

test("observations use a real non-main checkout and never replace missing work",async t=>{
  const data=await fixture(t);
  const {git,repo,remote}=data;
  await git("push",remote,"main:master");
  repo.branch="master";
  const task=await checkout(repo,randomUUID(),data);
  await taskGit(task,["mv","test.txt","new.txt"]);
  writeFileSync(join(task.folder,"another.txt"),"change");
  assert.deepEqual(await observeCheckout(task),{head:task.base,branch:task.branch,changed:2});
  assert.equal(await observeCheckout({...task,branch:"master"}),null);
  await assert.rejects(checkout(repo,randomUUID(),{...data,requireExisting:true}),/missing/);
});

test("clean recovery evidence includes ignored files and never reuses the cancelled signal",async t=>{
  const data=await fixture(t);
  const task=await checkout(data.repo,randomUUID(),data);
  const stopped=AbortSignal.abort();
  assert.equal(await observeCheckout(task,stopped,true),null);
  assert.equal((await observeCheckout(task,undefined,true)).clean,true);
  writeFileSync(join(task.admin,"info/exclude"),"ignored.txt\n");
  writeFileSync(join(task.folder,"ignored.txt"),"new");
  const ignored=await observeCheckout(task,undefined,true);
  assert.equal(ignored.changed,0);
  assert.equal(ignored.clean,false);
  writeFileSync(join(task.folder,"test.txt"),"edited");
  assert.equal((await observeCheckout(task,undefined,true)).changed,1);
});

test("folder evidence detects same-size edits and refuses symlinks",async t=>{
  const {folderStamp}=await import("./resident-outbound.mjs");
  const {symlinkSync}=await import("node:fs");
  const folder=realpathSync(mkdtempSync(join(tmpdir(),"deck-stamp-")));
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  writeFileSync(join(folder,"a"),"one");
  const first=await folderStamp(folder);
  assert.ok(first);
  assert.equal(await folderStamp(folder),first);
  writeFileSync(join(folder,"a"),"two");
  assert.notEqual(await folderStamp(folder),first);
  symlinkSync("a",join(folder,"b"));
  assert.equal(await folderStamp(folder),null);
});

test("live source previews omit sensitive paths, secrets and untracked contents",async t=>{
  const {changes,safeProgress,observeChanges}=await import("./resident-progress.mjs");
  const data=await fixture(t);
  const task=await checkout(data.repo,randomUUID(),data);
  writeFileSync(join(task.folder,"test.txt"),"changed");
  writeFileSync(join(task.folder,"new.ts"),"hidden content");
  writeFileSync(join(task.folder,"secrets.ts"),"private");
  const view=safeProgress(await changes(task));
  assert.equal(view.total,2);
  assert.deepEqual(view.files[0],{name:"test.txt",add:1,del:1,patch:"-base\n+changed"});
  assert.deepEqual(view.files[1],{name:"new.ts",fresh:true});
  const activity=[];
  const finish=await observeChanges(task,()=>{},line=>activity.push(line));
  assert.deepEqual(activity,[]);
  writeFileSync(join(task.folder,"test.txt"),"password=doNotSend");
  await finish();
  assert.deepEqual(activity,["Updated test.txt"]);
  assert.equal(safeProgress(await changes(task)).files[0].patch,undefined);
  assert.deepEqual(safeProgress({files:[{name:"../outside.js",fresh:true},{name:"/etc/file.ts",fresh:true}]}).files,[]);
});
