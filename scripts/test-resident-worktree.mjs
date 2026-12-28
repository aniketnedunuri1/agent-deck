import { capture, workspaceAction, finishCleanup, prTarget, updateExistingPR } from "./resident-delivery.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { initWorktrees, getWorktree, prepareWorktree, validateWorktree, finishWorktree } from "./resident-worktree.mjs";

function fixture(t) {
  const temp = realpathSync(mkdtempSync(path.join(tmpdir(),"resident-write-")));
  const root = path.join(temp,"state");
  const cwd = path.join(temp,"project");
  const before = process.env;
  process.env = {HOME:temp,PATH:before.PATH,CODEX_HOME:path.join(temp,"codex"),DECK_RESIDENTS_DIR:root};
  mkdirSync(root);
  mkdirSync(cwd);
  function git(dir,...args) {
    return execFileSync("git",args,{cwd:dir,encoding:"utf8",stdio:"pipe"}).trim();
  }
  git(cwd,"init");
  writeFileSync(path.join(cwd,"main.txt"),"base\n");
  git(cwd,"add",".");
  git(cwd,"-c","user.name=Fixture","-c","user.email=fixture@example.invalid","commit","-m","fixture");
  writeFileSync(path.join(cwd,"main.txt"),"unstaged\n");
  writeFileSync(path.join(cwd,".git/hooks/post-checkout"),"#!/bin/sh\ntouch '"+temp+"/hook'\n",{mode:0o755});
  const open = ()=>new DatabaseSync(path.join(root,"state.sqlite"));
  let db = open();
  db.exec("CREATE TABLE tasks(id TEXT PRIMARY KEY,project TEXT)");
  db.prepare("INSERT INTO tasks VALUES('one',?),('two',?)").run(cwd,cwd);
  initWorktrees(db);
  function restart() {
    db.close();
    db = open();
    initWorktrees(db);
    return db;
  }
  t.after(()=>{
    process.env = before;
    db.close();
    rmSync(temp,{recursive:true,force:true});
  });
  return {db,git,temp,root,cwd,restart};
}

test("independent detached tasks retain unstaged and new edits across cancellation, restart and retry",t=>{
  const {db,git,temp,root,cwd,restart} = fixture(t);
  process.env.GIT_DIR = path.join(temp,"unrelated");
  process.env.GIT_INDEX_FILE = path.join(temp,"unrelated-index");
  const one = prepareWorktree(db,"one",cwd,root);
  const two = prepareWorktree(db,"two",cwd,root);
  delete process.env.GIT_DIR;
  delete process.env.GIT_INDEX_FILE;
  assert.equal(existsSync(path.join(temp,"hook")),false);
  assert.notEqual(one,two);
  assert.equal(git(one,"branch","--show-current"),"");
  writeFileSync(path.join(one,"main.txt"),"changed\n");
  writeFileSync(path.join(one,"new.txt"),"new line\napi_key = hiddenvalue\nBearer examplevalue\n");
  writeFileSync(path.join(one,".env.local"),"excluded");
  mkdirSync(path.join(one,"nested"));
  writeFileSync(path.join(one,"nested/auth.json"),"excluded");
  writeFileSync(path.join(one,"nested/.env"),"excluded");
  mkdirSync(path.join(one,".codex"));
  writeFileSync(path.join(one,".codex/config.toml"),"excluded");
  writeFileSync(path.join(two,"main.txt"),"second \n");
  finishWorktree(db,"one","cancelled","Tests stopped\nTOKEN=hiddenvalue");
  finishWorktree(db,"two","completed");
  assert.equal(git(one,"diff","--cached","--name-only"),"");
  assert.equal(git(cwd,"status","--porcelain"),"M main.txt");
  assert.equal(readFileSync(path.join(cwd,"main.txt"),"utf8"),"unstaged\n");
  const next = restart();
  const a = getWorktree(next,"one");
  assert.equal(a.state,"cancelled");
  assert.match(a.checks,/Passed\nTests stopped/);
  assert.equal(a.base,git(cwd,"rev-parse","HEAD"));
  assert.match(a.diff,/\+changed/);
  assert.match(a.diff,/\+new line/);
  assert.doesNotMatch(a.diff,/excluded|second|unstaged|hiddenvalue|examplevalue/);
  assert.doesNotMatch(a.checks,/hiddenvalue/);
  const b = getWorktree(next,"two");
  assert.match(b.diff,/\+second/);
  assert.match(b.checks,/Whitespace problems/);
  assert.equal(prepareWorktree(next,"one",cwd,root),one);
  assert.equal(readFileSync(path.join(one,"new.txt"),"utf8"),"new line\napi_key = hiddenvalue\nBearer examplevalue\n");
  assert.equal(getWorktree(next,"one").state,"running");
});

test("reject mismatched project, checkout substitution and missing task without discarding edits",t=>{
  const {db,root,cwd} = fixture(t);
  assert.throws(()=>prepareWorktree(db,"one",root,root),/belong/);
  assert.throws(()=>prepareWorktree(db,"two",cwd,cwd),/separate/);
  const dir = prepareWorktree(db,"one",cwd,root);
  renameSync(dir,dir+"-moved");
  symlinkSync(cwd,dir);
  assert.throws(()=>validateWorktree(db,"one",cwd,root),/missing or changed/);
  rmSync(dir);
  assert.throws(()=>prepareWorktree(db,"one",cwd,root),/missing or changed/);
  finishWorktree(db,"one","interrupted");
  assert.match(getWorktree(db,"one").diff,/unavailable/);
  assert.equal(existsSync(dir+"-moved"),true);
});

test("block repository checkout filters and changed branches before reuse",t=>{
  const {db,git,root,cwd} = fixture(t);
  git(cwd,"config","filter.fixture.smudge","false");
  assert.throws(()=>prepareWorktree(db,"one",cwd,root),/filter/);
  git(cwd,"config","--unset","filter.fixture.smudge");
  const dir = prepareWorktree(db,"one",cwd,root);
  git(dir,"-c","core.hooksPath=/dev/null","checkout","-b","unexpected");
  assert.throws(()=>prepareWorktree(db,"one",cwd,root),/missing or changed/);
});

test("refuse substituted Git metadata before previewing or reusing a workspace",t=>{
  const {db,git,root,cwd} = fixture(t);
  const dir = prepareWorktree(db,"one",cwd,root);
  const admin = git(dir,"rev-parse","--absolute-git-dir");
  const other = prepareWorktree(db,"two",cwd,root);
  const replacements = [
    [path.join(dir,".git"),readFileSync(path.join(other,".git"))],
    [path.join(admin,"commondir"),path.join(other,".git")],
    [path.join(admin,"gitdir"),path.join(cwd,".git")],
    [path.join(admin,"HEAD"),"ref: refs/heads/main"]
  ];
  for (const [file,value] of replacements) {
    const original = readFileSync(file);
    writeFileSync(file,value);
    assert.throws(()=>validateWorktree(db,"one",cwd,root),/missing or changed/);
    finishWorktree(db,"one","interrupted");
    assert.match(getWorktree(db,"one").diff,/unavailable/);
    writeFileSync(file,original);
  }
  assert.equal(validateWorktree(db,"one",cwd,root),dir);
  writeFileSync(path.join(admin,"config.worktree"),"[core]\nworktree = "+cwd);
  assert.throws(()=>validateWorktree(db,"one",cwd,root),/missing or changed/);
});

test("retry isolates a previously checked-out config but preserves modified files and symlinks",t=>{
  const {db,git,root,cwd,temp} = fixture(t);
  const name = ".codex/config.toml";
  const content = '[mcp_servers.fixture]\nurl="http://127.0.0.1:1/mcp"\n';
  mkdirSync(path.join(cwd,".codex"));
  writeFileSync(path.join(cwd,name),content);
  git(cwd,"add",name);
  git(cwd,"-c","user.name=Fixture","-c","user.email=fixture@example.invalid","commit","-m","config");
  const tree = prepareWorktree(db,"one",cwd,root);
  const file = path.join(tree,name);
  assert.equal(existsSync(file),false);
  assert.equal(git(tree,"status","--porcelain"),"");
  git(tree,"update-index","--no-skip-worktree",name);
  git(tree,"restore","--",name);
  writeFileSync(file,"changed");
  prepareWorktree(db,"one",cwd,root);
  assert.equal(readFileSync(file,"utf8"),"changed");
  writeFileSync(file,content);
  prepareWorktree(db,"one",cwd,root);
  assert.equal(existsSync(file),false);
  assert.equal(git(tree,"status","--porcelain"),"");
  renameSync(path.join(tree,".codex"),path.join(temp,"prior"));
  symlinkSync(path.join(cwd,".codex"),path.join(tree,".codex"));
  prepareWorktree(db,"one",cwd,root);
  assert.equal(readFileSync(path.join(cwd,name),"utf8"),content);
});

function commit(git,cwd,...files) {
  git(cwd,"add","--",...files);
  git(cwd,"-c","user.name=Fixture","-c","user.email=fixture@example.invalid","commit","-m","update");
  return git(cwd,"rev-parse","HEAD");
}

test("legacy linked source follows committed HEAD only, keeping the detached task, dependencies and omitted config",t=>{
  const {db,git,root,cwd,temp,restart} = fixture(t);
  const source = path.join(temp,"linked");
  git(cwd,"-c","core.hooksPath=/dev/null","worktree","add","-b","feature/engine",source);
  const config = ".codex/config.toml";
  mkdirSync(path.join(source,".codex"));
  writeFileSync(path.join(source,config),'model="test"');
  writeFileSync(path.join(source,".gitignore"),"node_modules/\n");
  const base=commit(git,source,config,".gitignore");
  db.prepare("UPDATE tasks SET project=?").run(source);
  const tree=prepareWorktree(db,"one",source,root);
  db.exec("DROP TABLE resident_worktree_sync");
  mkdirSync(path.join(tree,"node_modules"));
  writeFileSync(path.join(tree,"node_modules","installed"),"safe");
  writeFileSync(path.join(source,"main.txt"),"new base");
  commit(git,source,"main.txt");
  writeFileSync(path.join(source,config),'model="changed"');
  const target=commit(git,source,config);
  writeFileSync(path.join(source,"main.txt"),"source edits");
  const next=restart(), activity=[];
  assert.equal(prepareWorktree(next,"one",source,root,msg=>activity.push(msg)),tree);
  assert.match(activity.join(),new RegExp("Synced.*"+base.slice(0,8)+".*"+target.slice(0,8)));
  assert.equal(getWorktree(next,"one").base,target);
  assert.equal(git(tree,"branch","--show-current"),"");
  assert.equal(git(tree,"status","--porcelain"),"");
  assert.equal(readFileSync(path.join(tree,"main.txt"),"utf8"),"new base");
  assert.equal(readFileSync(path.join(tree,"node_modules","installed"),"utf8"),"safe");
  assert.equal(existsSync(path.join(tree,config)),false);
  assert.equal(readFileSync(path.join(source,"main.txt"),"utf8"),"source edits");
  assert.equal(readFileSync(path.join(cwd,"main.txt"),"utf8"),"unstaged\n");
  assert.equal(existsSync(path.join(temp,"hook")),false);
});

test("stale dirty, ignored, untracked and hidden edits stay intact and accessible across writes",t=>{
  const {db,git,root,cwd} = fixture(t);
  writeFileSync(path.join(cwd,".gitignore"),"ignored\n");
  const base=commit(git,cwd,".gitignore");
  const tree=prepareWorktree(db,"one",cwd,root);
  writeFileSync(path.join(cwd,"ignored"),"incoming");
  git(cwd,"add","-f","ignored");
  commit(git,cwd,"main.txt");
  for (const name of ["ignored","untracked","main.txt"]) {
    const file=path.join(tree,name);
    writeFileSync(file,"retain");
    const activity=[];
    const check=()=>{
      assert.equal(prepareWorktree(db,"one",cwd,root,msg=>activity.push(msg)),tree);
      assert.match(activity.pop(),/changes preserved/);
      assert.equal(getWorktree(db,"one").base,base);
      assert.equal(readFileSync(file,"utf8"),"retain");
    };
    check();
    if (name==="main.txt") {
      git(tree,"update-index","--assume-unchanged",name);
      check();
    } else rmSync(file);
  }
});

test("a switched source branch or non-fast-forward history never moves the task",t=>{
  const {db,git,root,cwd} = fixture(t);
  const branch=git(cwd,"branch","--show-current");
  const base=commit(git,cwd,"main.txt");
  const tree=prepareWorktree(db,"one",cwd,root);
  const activity=[];
  const check=expected=>{
    assert.equal(prepareWorktree(db,"one",cwd,root,msg=>activity.push(msg)),tree);
    assert.match(activity.pop(),expected);
    assert.equal(git(tree,"rev-parse","HEAD"),base);
  };
  git(cwd,"-c","core.hooksPath=/dev/null","checkout","-b","other");
  writeFileSync(path.join(cwd,"other"),"other");
  commit(git,cwd,"other");
  check(/branch changed/);
  git(cwd,"-c","core.hooksPath=/dev/null","checkout",branch);
  writeFileSync(path.join(cwd,"main.txt"),"divergent");
  git(cwd,"-c","user.name=Fixture","-c","user.email=fixture@example.invalid","commit","-a","--amend","-m","rewrite");
  check(/diverged/);
});

test("restart recovers only a verified, pre-recorded sync target after Git moved HEAD",t=>{
  const {db,git,root,cwd,restart} = fixture(t);
  const tree=prepareWorktree(db,"one",cwd,root);
  const target=commit(git,cwd,"main.txt");
  git(tree,"-c","core.hooksPath=/dev/null","checkout","--detach",target);
  assert.throws(()=>prepareWorktree(db,"one",cwd,root),/missing or changed/);
  db.prepare("UPDATE resident_worktree_sync SET pending=? WHERE taskId='one'").run(target);
  const next=restart();
  assert.equal(prepareWorktree(next,"one",cwd,root),tree);
  assert.equal(getWorktree(next,"one").base,target);
  assert.equal(next.prepare("SELECT pending FROM resident_worktree_sync").get().pending,null);
});

function managed(f) {
  const {db,cwd,root,git}=f;
  db.exec("CREATE TABLE native_sessions(taskId TEXT, state TEXT,revision INTEGER)");
  git(cwd,"config","user.name","Fixture");
  git(cwd,"config","user.email","fixture@example.invalid");
  git(cwd,"remote","add","origin","https://github.com/example/task.git");
  git(cwd,"branch","-M","main");
  const dir=prepareWorktree(db,"one",cwd,root,()=>{},true);
  const row=()=>getWorktree(db,"one");
  const action=(step,decision,run=()=>assert.fail("Unexpected network"))=>workspaceAction(db,root,
    {project:cwd,taskId:"one",step,decision},Date.now(),run);
  const review=step=>{action(step);return row().review.id;};
  return {dir,row,action,review};
}

test("managed branches isolate parallel work, reject stale direct writes and preserve unrelated checkout edits",t=>{
  const f=fixture(t),{db,root,cwd,git}=f;
  const {dir,row,action,review}=managed(f);
  const other=prepareWorktree(db,"two",cwd,root,()=>{},true);
  assert.notEqual(row().taskBranch,git(other,"branch","--show-current"));
  assert.equal(prepareWorktree(db,"one",cwd,root),dir);
  const file=path.join(dir,"new.txt");
  writeFileSync(file,"first\n");
  const old=review("apply");
  assert.match(row().review.review.edits,/main.txt/);
  writeFileSync(file,"second\n");
  assert.throws(()=>action("apply",old),/changed/);
  const id=review("apply");
  action("apply",id);
  assert.equal(readFileSync(path.join(cwd,"new.txt"),"utf8"),"second\n");
  assert.equal(readFileSync(path.join(cwd,"main.txt"),"utf8"),"unstaged\n");
  assert.throws(()=>action("apply",id),/conflict/);
  assert.throws(()=>review("close"),/Preserve/);
  writeFileSync(path.join(dir,".env"),"hidden");
  assert.throws(()=>review("apply"),/sensitive/);
});

test("delivery binds passing tests, origin, push, PR and merge to independent exact decisions",t=>{
  const f=fixture(t),{db,root,cwd,git}=f;
  const {dir,row,action,review}=managed(f);
  writeFileSync(path.join(dir,"new.txt"),"tested\n");
  finishWorktree(db,"one","completed");
  assert.throws(()=>review("prepare"),/tests/);
  db.prepare("UPDATE resident_branches SET tested=?").run(capture(dir,row().base).tree);
  const branch=row().taskBranch,parent=row().base;
  action("prepare",review("prepare"));
  assert.throws(()=>review("close"),/unmerged/);
  const sha=row().base;
  const repo={full_name:"example/task"};
  const pull={head:{ref:branch,sha,repo},base:{ref:"main",sha:parent,repo},number:4,state:"open",draft:false,merged:false};
  const calls=[];
  const mergeSha="b".repeat(40);
  let remoteBase=parent,remoteTask="",mergeParent=parent;
  const run=(_,tool,args)=>{
    calls.push(tool);
    if (tool==="git") {
      if (args.includes("push")) {
        assert.equal(remoteTask,"");
        assert.ok(args.includes("--force-with-lease=refs/heads/"+branch+":"));
        assert.equal(args.at(-1),sha+":refs/heads/"+branch);
        remoteTask=sha;
        return "";
      }
      assert.ok(args.includes("ls-remote"));
      const ref=args.at(-1);
      const head=ref==="refs/heads/main" ? remoteBase : remoteTask;
      return head ? head+"\t"+ref : "";
    }
    if (args.includes("PUT")) {
      assert.ok(args.includes("sha="+sha));
      assert.ok(args.includes("merge_method=merge"));
      return JSON.stringify({merged:true,sha:mergeSha});
    }
    if (args.at(-1)==="repos/example/task/commits/"+mergeSha) {
      return JSON.stringify({sha:mergeSha,parents:[{sha:mergeParent},{sha}]});
    }
    return JSON.stringify(pull);
  };
  const push=review("push");
  assert.match(row().review.review.diff,/\+tested/);
  assert.throws(()=>action("pull",push,run));
  assert.equal(calls.length,0);
  remoteTask=parent;
  assert.throws(()=>action("push",push,run),/already exists/);
  remoteTask="";
  let probes=0;
  assert.throws(()=>action("push",review("push"),(...args)=>{
    const result=run(...args);
    if (++probes===2) git(cwd,"remote","set-url","origin","https://github.com/example/other.git");
    return result;
  }),/changed/);
  assert.equal(probes,2);
  assert.equal(remoteTask,"");
  git(cwd,"remote","set-url","origin","https://github.com/example/task.git");
  action("push",review("push"),run);
  assert.throws(()=>action("push",push,run));
  remoteBase=sha;
  assert.throws(()=>action("pull",review("pull"),run),/Remote base/);
  assert.ok(!calls.includes("gh"));
  remoteBase=parent;
  action("pull",review("pull"),run);
  assert.equal(row().delivery.number,4);
  pull.base.sha=sha;
  assert.throws(()=>action("merge",review("merge"),run),/changed/);
  pull.base.sha=parent;
  pull.draft=true;
  assert.throws(()=>action("merge",review("merge"),run),/changed/);
  pull.draft=false;
  assert.equal(calls.filter(tool=>tool==="gh").length,3);
  assert.throws(()=>action("merge",review("merge"),(...args)=>{
    const result=run(...args);
    if (args[1]==="gh") writeFileSync(path.join(dir,"edited"),"preserve");
    return result;
  }),/changed/);
  assert.equal(calls.filter(tool=>tool==="gh").length,4);
  assert.equal(readFileSync(path.join(dir,"edited"),"utf8"),"preserve");
  rmSync(path.join(dir,"edited"));
  mergeParent="c".repeat(40);
  assert.throws(()=>action("merge",review("merge"),run),/could not be verified/);
  finishCleanup(db,"one",root);
  assert.ok(existsSync(dir));
  assert.ok(!row().delivery.merged);
  mergeParent=parent;
  action("merge",review("merge"),run);
  assert.ok(row().delivery.merged);
  assert.equal(row().delivery.mergeSha,mergeSha);
  finishCleanup(db,"one",root);
  assert.ok(!existsSync(dir));
  assert.equal(git(cwd,"branch","--list",branch),"");
  assert.equal(readFileSync(path.join(cwd,"main.txt"),"utf8"),"unstaged\n");
});

test("cleanup resumes after worktree removal and never deletes a moved branch",t=>{
  const f=fixture(t),{db,root,cwd,git}=f;
  const {dir,row,action,review}=managed(f);
  const {taskBranch,base}=row();
  action("close",review("close"));
  git(cwd,"worktree","remove",dir);
  const head=commit(git,cwd,"main.txt");
  git(cwd,"update-ref","refs/heads/"+taskBranch,head,base);
  assert.throws(()=>finishCleanup(db,"one",root));
  assert.equal(git(cwd,"rev-parse",taskBranch),head);
  git(cwd,"update-ref","refs/heads/"+taskBranch,base,head);
  finishCleanup(db,"one",root);
  assert.equal(row(),null);
});

test("remote sync needs approval, fast-forwards a clean branch and holds dirty or divergent work",t=>{
  const f=fixture(t),{cwd,git,db,root}=f;
  const {dir,row,action,review}=managed(f);
  const before=row().base;
  const head=commit(git,cwd,"main.txt");
  const calls=[];
  const fetch=(_dir,program,args)=>{
    assert.equal(program,"git");
    assert.ok(args.includes("fetch"));
    calls.push(args);
    assert.match(args.at(-1),/^refs\/heads\/main:refs\/deck\/bases\/[a-f0-9-]{36}$/);
    git(cwd,"update-ref",args.at(-1).split(":")[1],head);
  };
  const id=review("sync");
  assert.equal(calls.length,0);
  action("sync",id,fetch);
  assert.equal(row().base,head);
  assert.equal(git(dir,"branch","--show-current"),row().taskBranch);
  assert.equal(prepareWorktree(db,"one",cwd,root),dir);
  assert.throws(()=>action("sync",id,fetch));
  const pending=review("sync");
  assert.throws(()=>action("sync",pending,(_dir,_tool,args)=>{
    git(cwd,"update-ref",args.at(-1).split(":")[1],before);
  }),/diverged/);
  writeFileSync(path.join(dir,"dirty.txt"),"keep");
  assert.throws(()=>review("sync"),/clean/);
  assert.equal(calls.length,1);
});

test("preparing delivery preserves the isolated project config without restoring it",t=>{
  const f=fixture(t),{db,cwd,git}=f;
  mkdirSync(path.join(cwd,".codex"));
  writeFileSync(path.join(cwd,".codex/config.toml"),"# private config\n");
  git(cwd,"add",".codex");
  git(cwd,"-c","user.name=Fixture","-c","user.email=fixture@example.invalid","commit","-m","config");
  const {dir,row,action,review}=managed(f);
  writeFileSync(path.join(dir,"new.txt"),"tested\n");
  finishWorktree(db,"one","completed");
  db.prepare("UPDATE resident_branches SET tested=?").run(capture(dir,row().base).tree);
  action("prepare",review("prepare"));
  assert.equal(git(dir,"show","HEAD:.codex/config.toml"),"# private config");
  assert.equal(existsSync(path.join(dir,".codex/config.toml")),false);
  assert.equal(git(dir,"status","--porcelain"),"");
});

test("new managed tasks pin the approved feature checkout even when main exists",t=>{
  const {db,cwd,root,git,temp}=fixture(t);
  git(cwd,"branch","-M","main");
  const linked=path.join(temp,"linked");
  git(cwd,"-c","core.hooksPath=/dev/null","worktree","add","-b","feature/test",linked);
  git(linked,"-c","user.name=Test","-c","user.email=t@example.invalid","commit","--allow-empty","-m","feature");
  db.prepare("UPDATE tasks SET project=?").run(linked);
  const dir=prepareWorktree(db,"one",linked,root,()=>{},true);
  assert.equal(git(dir,"rev-parse","HEAD"),git(linked,"rev-parse","HEAD"));
  assert.equal(db.prepare("SELECT branch FROM resident_worktree_sync").get().branch,"refs/heads/feature/test");
});

test("closing a managed task preserves ignored dependency contents outside the tree",t=>{
  const f=fixture(t),{db,cwd,git,root}=f;
  writeFileSync(path.join(cwd,".gitignore"),"/node_modules/\n");
  git(cwd,"add",".gitignore");
  git(cwd,"-c","user.name=Test","-c","user.email=t@example.invalid","commit","-m","ignore deps");
  const {dir,action,review}=managed(f);
  mkdirSync(path.join(dir,"node_modules"));
  writeFileSync(path.join(dir,"node_modules","private"),"keep");
  action("close",review("close"));
  finishCleanup(db,"one",root);
  assert.equal(existsSync(dir),false);
  const parent=path.dirname(dir);
  const retained=readdirSync(parent).find(name=>name.startsWith("retained-one-"));
  assert.equal(readFileSync(path.join(parent,retained,"node_modules","private"),"utf8"),"keep");
});
test("direct deletion is explicit and preserves staged, hidden and changed checkout files",t=>{
  const f=fixture(t),{cwd,git}=f;
  const {dir,row,action,review}=managed(f);
  const file=path.join(cwd,"main.txt");
  rmSync(path.join(dir,"main.txt"));
  assert.throws(()=>review("apply"),/conflict/);
  git(cwd,"add","main.txt");
  assert.throws(()=>review("apply"),/conflict/);
  git(cwd,"restore","--staged","main.txt");
  git(cwd,"update-index","--assume-unchanged","main.txt");
  assert.throws(()=>review("apply"),/conflict/);
  assert.equal(readFileSync(file,"utf8"),"unstaged\n");
  git(cwd,"update-index","--no-assume-unchanged","main.txt");
  writeFileSync(file,"base\n");
  const stale=review("apply");
  assert.deepEqual(row().review.review.deleted,["main.txt"]);
  writeFileSync(file,"operator edit\n");
  assert.throws(()=>action("apply",stale),/conflict/);
  assert.equal(readFileSync(file,"utf8"),"operator edit\n");
  writeFileSync(file,"base\n");
  action("apply",review("apply"));
  assert.equal(existsSync(file),false);
  assert.equal(git(cwd,"show",":main.txt"),"base");
});

test("hidden entries, symlinks, sensitive files and dangerous push defaults stop review",t=>{
  const f=fixture(t),{cwd,git}=f;
  const {dir,review}=managed(f);
  git(dir,"update-index","--assume-unchanged","main.txt");
  assert.throws(()=>review("apply"),/Hidden/);
  git(dir,"update-index","--no-assume-unchanged","main.txt");
  const link=path.join(dir,"link");
  symlinkSync("main.txt",link);
  assert.throws(()=>review("apply"),/linked/);
  rmSync(link);
  for (const file of ["id_ed25519",".gitattributes","creds.key",".gitmodules"]) {
    writeFileSync(path.join(dir,file),"private\n");
    assert.throws(()=>review("apply"),/sensitive/);
    rmSync(path.join(dir,file));
  }
  git(cwd,"config","push.pushOption","unexpected");
  assert.throws(()=>review("sync"),/overrides/);
});

test("cleanup rechecks preservation after interruption and refuses symbolic task branches",t=>{
  const f=fixture(t),{cwd,git,db,root}=f;
  const original=git(cwd,"rev-parse","HEAD");
  const later=commit(git,cwd,"main.txt");
  const {dir,row,action,review}=managed(f);
  action("close",review("close"));
  git(cwd,"update-ref","refs/heads/main",original,later);
  assert.throws(()=>finishCleanup(db,"one",root),/unmerged/);
  assert.ok(existsSync(dir));
  git(cwd,"update-ref","refs/heads/main",later,original);
  git(cwd,"symbolic-ref","refs/heads/"+row().taskBranch,"refs/heads/main");
  assert.throws(()=>finishCleanup(db,"one",root));
  assert.ok(existsSync(dir));
  assert.equal(git(cwd,"rev-parse","main"),later);
});

test("interrupted sync before Git moved releases the hold and unfinished Git operations block writes",t=>{
  const f=fixture(t),{db,cwd,git,root}=f;
  const {dir,row,action,review}=managed(f);
  db.prepare("UPDATE resident_worktree_sync SET pending=?").run("a".repeat(40));
  assert.throws(()=>review("close"));
  assert.equal(prepareWorktree(db,"one",cwd,root),dir);
  assert.equal(db.prepare("SELECT pending FROM resident_worktree_sync").get().pending,null);
  writeFileSync(path.join(dir,"local"),"local\n");
  const apply=review("apply");
  writeFileSync(path.join(cwd,".git","MERGE_HEAD"),row().base+"\n");
  assert.throws(()=>action("apply",apply),/Git operation/);
  assert.ok(!existsSync(path.join(cwd,"local")));
  rmSync(path.join(dir,"local"));
  const close=review("close");
  writeFileSync(path.join(git(dir,"rev-parse","--absolute-git-dir"),"CHERRY_PICK_HEAD"),row().base+"\n");
  assert.throws(()=>action("close",close),/missing or changed/);
  assert.ok(existsSync(dir));
});

function existingPR(t) {
  const {db,git,cwd,root,temp}=fixture(t);
  git(cwd,"remote","add","origin","https://github.com/example/task.git");
  git(cwd,"branch","-M","main");
  assert.throws(()=>prTarget(cwd),/feature branch/);
  git(cwd,"branch","-M","feature/existing");
  const dir=prepareWorktree(db,"one",cwd,root,()=>{},true);
  const request={taskId:"one",project:cwd,number:12,...prTarget(cwd)};
  const {repo,branch,base}=request;
  assert.equal(branch,"feature/existing");
  assert.equal(base,git(dir,"rev-parse","HEAD"));
  const metadata={full_name:repo,default_branch:"main"};
  const pull={number:12,state:"open",merged:false,draft:false,
    head:{ref:branch,sha:base,repo:metadata},base:{ref:"main",sha:base,repo:metadata}};
  const testTree=()=>{
    finishWorktree(db,"one","completed");
    const {tree}=capture(dir,base);
    db.prepare("UPDATE resident_branches SET tested=? WHERE taskId='one'").run(tree);
    return tree;
  };
  const update=(run,recheck=()=>{},opts={})=>updateExistingPR(db,root,{...request,...opts},recheck,run);
  writeFileSync(path.join(dir,"new.txt"),"tested\n");
  return {db,git,cwd,temp,dir,request,pull,update,testTree};
}

test("update only the selected existing PR with one tested commit, preserving local refs and edits",async t=>{
  const {git,cwd,temp,dir,request,pull,update,testTree}=existingPR(t);
  const tree=testTree();
  const {base,branch}=request;
  const ref="refs/heads/"+branch;
  const bare=path.join(temp,"remote.git");
  git(cwd,"init","--bare",bare);
  git(cwd,"push",bare,base+":"+ref);
  const commands=[];
  const run=async (project,tool,args)=>{
    assert.equal(project,cwd);
    commands.push(tool);
    if (tool==="gh") {
      assert.deepEqual(args,["api","--hostname","github.com","repos/example/task/pulls/12"]);
      pull.head.sha=git(bare,"rev-parse",ref);
      return JSON.stringify(pull);
    }
    assert.equal(tool,"git");
    assert.ok(args.includes("push"));
    assert.ok(args.includes("--force-with-lease="+ref+":"+base));
    assert.equal(args.at(-2),"https://github.com/example/task.git");
    assert.match(args.at(-1),/^[a-f0-9]{40}:refs\/heads\/feature\/existing$/);
    // Execute the real Git command against a local bare fixture only.
    return git(cwd,...args.slice(0,-2),bare,args.at(-1));
  };
  const {head}=await update(run);
  assert.deepEqual(commands,["gh","git","gh"]);
  assert.equal(git(bare,"rev-parse",ref),head);
  assert.equal(git(bare,"rev-list","--parents","-1",head),head+" "+base);
  assert.equal(git(bare,"rev-parse",head+"^{tree}"),tree);
  assert.equal(git(bare,"for-each-ref","--format=%(refname)"),ref);
  assert.equal(git(cwd,"rev-parse","HEAD"),base);
  assert.equal(git(dir,"rev-parse","HEAD"),base);
  assert.equal(readFileSync(path.join(cwd,"main.txt"),"utf8"),"unstaged\n");
  assert.equal(readFileSync(path.join(dir,"new.txt"),"utf8"),"tested\n");
  await assert.rejects(update(run),/open pull request/);
  assert.deepEqual(commands,["gh","git","gh","gh"]);
});

test("existing PR delivery stops for untested, staged, sensitive, deleted and changed files",async t=>{
  const {db,git,dir,update,testTree}=existingPR(t);
  const noNetwork=()=>assert.fail("No remote contact expected");
  finishWorktree(db,"one","completed");
  await assert.rejects(update(noNetwork),/tests/);
  testTree();
  git(dir,"add","new.txt");
  await assert.rejects(update(noNetwork),/Unstage/);
  git(dir,"reset","--","new.txt");
  writeFileSync(path.join(dir,"new.txt"),"untested\n");
  await assert.rejects(update(noNetwork),/tests/);
  writeFileSync(path.join(dir,".env"),"private\n");
  await assert.rejects(update(noNetwork),/sensitive/);
  rmSync(path.join(dir,".env"));
  rmSync(path.join(dir,"main.txt"));
  testTree();
  await assert.rejects(update(noNetwork),/deletions/);
});

test("existing PR delivery rejects stale, mismatched, default, closed and draft targets before push",async t=>{
  const {update,testTree,pull,dir}=existingPR(t);
  testTree();
  const other={full_name:"example/other"};
  for (const changes of [{number:19},{draft:true},{merged:true},{state:"closed"},
    {head:{...pull.head,repo:other}},{head:{...pull.head,ref:"feature/other"}},
    {head:{...pull.head,sha:"b".repeat(40)}},{base:{...pull.base,repo:other}},
    {base:{...pull.base,ref:pull.head.ref}},
    {base:{...pull.base,repo:{...pull.base.repo,default_branch:pull.head.ref}}}]) {
    await assert.rejects(update((_,tool)=>{
      assert.equal(tool,"gh");
      return JSON.stringify({...pull,...changes});
    }),/open pull request/);
  }
  await assert.rejects(update((_,tool)=>{
    assert.equal(tool,"gh");
    writeFileSync(path.join(dir,"new.txt"),"late edit\n");
    return JSON.stringify(pull);
  }),/tests/);
});

test("existing PR revocation stops dispatch and uncertain pushes are never repeated",async t=>{
  const {update,testTree,pull,db,dir,request}=existingPR(t);
  testTree();
  let calls=0;
  const run=()=>{ calls++; return JSON.stringify(pull); };
  await assert.rejects(update(run,()=>{ if (calls) throw Error("revoked"); }),/revoked/);
  assert.equal(calls,1);
  await assert.rejects(update(run),/uncertain/);
  assert.equal(calls,4);
  assert.equal(getWorktree(db,"one").delivery,null);
  assert.equal(getWorktree(db,"one").base,request.base);
  assert.equal(readFileSync(path.join(dir,"new.txt"),"utf8"),"tested\n");
});

test("chat location tracks the verified task, recorded source and checkout branch independently",async t=>{
  const {localLocation}=await import("./resident-location.mjs");
  const {db,root,cwd,git,temp}=fixture(t);
  const locate=(id="one",project=cwd)=>localLocation(db,root,id,project);
  git(cwd,"branch","-m","feature/header");
  git(cwd,"remote","add","origin","git@github.com:example/project.git");
  const first=git(cwd,"rev-parse","HEAD");
  assert.deepEqual(locate(),{branch:"feature/header",checkoutBranch:"feature/header",kind:"checkout",
    taskBranch:null,source:first,base:first,path:cwd,repo:"example/project",ahead:0,behind:0});
  assert.equal(locate("bad"),null);
  assert.equal(locate("one",temp),null);
  const dir=prepareWorktree(db,"one",cwd,root,()=>{},true);
  const taskBranch=git(dir,"branch","--show-current");
  git(cwd,"-c","user.name=Fixture","-c","user.email=test@example.invalid","commit","-am","next");
  const second=git(cwd,"rev-parse","HEAD");
  git(cwd,"checkout","-b","other",first);
  assert.deepEqual(locate(),{branch:"feature/header",checkoutBranch:"other",kind:"managed",taskBranch,
    source:second,base:first,path:dir,repo:"example/project",ahead:0,behind:1});
  assert.equal(prepareWorktree(db,"one",cwd,root),dir);
  assert.equal(locate().behind,0);
  git(dir,"checkout","--detach",first);
  assert.equal(locate(),null);
});

test("chat location compares a legacy detached task in a linked checkout and conceals unsafe origins",async t=>{
  const {localLocation}=await import("./resident-location.mjs");
  const {db,root,cwd,git,temp}=fixture(t);
  const project=path.join(temp,"linked");
  git(cwd,"worktree","add","-b","feature/example",project);
  db.prepare("UPDATE tasks SET project=? WHERE id='one'").run(project);
  git(project,"remote","add","origin","https://user:private@github.com/example/project.git");
  const locate=()=>localLocation(db,root,"one",project);
  const first=git(project,"rev-parse","HEAD");
  const dir=prepareWorktree(db,"one",project,root);
  db.exec("DELETE FROM resident_worktree_sync WHERE taskId='one'");
  git(project,"-c","user.name=Fixture","-c","user.email=test@example.invalid","commit","--allow-empty","-m","next");
  const second=git(project,"rev-parse","HEAD");
  assert.deepEqual(locate(),{branch:"feature/example",checkoutBranch:"feature/example",kind:"detached",
    source:second,base:first,path:dir,repo:null,ahead:0,behind:1,taskBranch:null});
  git(project,"remote","set-url","origin","https://github.com/example/project.git");
  assert.equal(locate().repo,"example/project");
  git(project,"remote","set-url","--push","origin","https://github.com/fork/project.git");
  assert.equal(locate().repo,null);
  renameSync(dir,dir+"-moved");
  assert.equal(locate(),null);
});

test("chat location only links an unambiguous same-repository open pull request",async()=>{
  const {lookupPull}=await import("./resident-location.mjs");
  const repo="example/project",branch="feature/ui",sha="a".repeat(40);
  const head={repo:{full_name:repo},sha,ref:branch};
  const pull={number:42,state:"open",head,base:{repo:{full_name:repo}}};
  const run=rows=>lookupPull(repo,branch,async args=>{
    assert.deepEqual(args,["api","--hostname","github.com","repos/example/project/pulls?state=open&head=example%3Afeature%2Fui"]);
    return JSON.stringify(rows);
  });
  assert.deepEqual(await run([pull]),{number:42,head:sha});
  assert.equal(await run([]),null);
  assert.equal(await run([{...pull,state:"closed"},{...pull,head:{...head,repo:{full_name:"fork/project"}}},
    {...pull,head:{...head,ref:"feature/other"}}]),null);
  await assert.rejects(run([pull,{...pull,number:43}]),/Multiple/);
  await assert.rejects(run([{...pull,head:{...head,sha:"bad"}}]),/Unexpected/);
  await assert.rejects(run([{...pull,head:{...head,repo:{full_name:42}}}]),/Unexpected/);
  await assert.rejects(lookupPull(repo,branch,()=>{throw Error("private");}),/^Error: Could not check GitHub\./);
  await assert.rejects(lookupPull("../bad",branch,()=>assert.fail()),/Choose/);
});

test("reviewing a single-word task edit leaves the clean source and its HEAD untouched",t=>{
  const {db,git,root,cwd} = fixture(t);
  writeFileSync(path.join(cwd,"main.txt"),"base\n");
  const head = git(cwd,"rev-parse","HEAD");
  assert.equal(git(cwd,"status","--porcelain"),"");
  const task = prepareWorktree(db,"one",cwd,root);
  writeFileSync(path.join(task,"main.txt"),"reviewed\n");
  finishWorktree(db,"one","completed");
  assert.equal(git(task,"diff","--name-only"),"main.txt");
  assert.match(getWorktree(db,"one").diff,/-base\n\+reviewed/);
  assert.equal(git(cwd,"rev-parse","HEAD"),head);
  assert.equal(git(cwd,"status","--porcelain"),"");
  assert.equal(readFileSync(path.join(cwd,"main.txt"),"utf8"),"base\n");
});
