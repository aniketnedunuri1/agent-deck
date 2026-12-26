import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
