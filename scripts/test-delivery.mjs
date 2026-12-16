import test from "node:test";
import assert from "node:assert/strict";
import { deliver } from "../src/lib/server/mission-delivery.ts";

const head="a".repeat(40),branch="mission/12345678-123",repo="owner/project";
const m={status:"approved",head,branch};
const target={repo,head,base:"main"};
const project={full_name:repo,default_branch:"main"};
const pull={number:6,state:"open",base:{ref:"main",repo:project},head:{ref:branch,sha:head,repo:project}};
function fixture() {
  const state={remote:"",pr:null,writes:[]};
  state.run=async(tool,cmd,path,...args)=>{
    if(tool==="git"){
      if(cmd==="rev-parse")return head;
      if(cmd==="remote")return "git@github.com:"+repo+".git";
      if(cmd==="ls-remote")return state.remote;
      assert.equal(cmd,"push");
      assert.deepEqual(args,[head+":refs/heads/"+branch]);
      state.remote=head;
      state.writes.push("push");
      return "";
    }
    assert.equal(tool,"gh");
    assert.equal(cmd,"api");
    if(path==="repos/"+repo)return JSON.stringify(project);
    if(path.includes("/commits/"))return JSON.stringify(state.pr?[state.pr]:[]);
    if(path.includes("/pulls?"))return "[]";
    if(path.endsWith("/pulls")){
      state.writes.push("create");
      state.pr=pull;
      return JSON.stringify(pull);
    }
    assert.ok(path.endsWith("/pulls/6/merge")&&args.includes("sha="+head));
    state.writes.push("merge");
    return '{"merged":true}';
  };
  return state;
}
test("publish, create and merge are distinct actions bound to the approved commit",async()=>{
  const s=fixture();
  const go=(step,extra)=>deliver(m,{...target,step,...extra},s.run);
  assert.equal((await go("status")).pushed,false);
  await go("push");
  await go("create",{title:"Title",body:"Body"});
  await assert.rejects(go("create",{title:"Another",body:""}));
  await assert.rejects(go("merge",{number:1}));
  assert.equal((await go("merge",{number:6})).pull.state,"merged");
  assert.deepEqual(s.writes,["push","create","merge"]);
});
test("reject stale approvals, changed targets and integration PRs",async()=>{
  const s=fixture();
  const push={...target,step:"push"};
  await assert.rejects(deliver({...m,status:"ready"},push,s.run));
  await assert.rejects(deliver(m,{...push,base:"other"},s.run));
  await assert.rejects(deliver(m,{...push,head:"b".repeat(40)},s.run));
  s.remote="b".repeat(40);
  await assert.rejects(deliver(m,push,s.run));
  s.remote=head;
  s.pr={...pull,head:{...pull.head,ref:"feature/integration"}};
  await assert.rejects(deliver(m,{...target,step:"merge",number:6},s.run));
  assert.deepEqual(s.writes,[]);
});
