import assert from "node:assert/strict";
import { test } from "node:test";
import { taskStates, unanswered, villageStations } from "../src/components/village-state.ts";

function mission(status,...states) {
  return {status,events:[],jobs:states.map((state,i)=>({state,title:"Task "+(i+1),depends:[]}))};
}
const moving=m=>villageStations(m).filter(s=>s.state==="working").map(s=>s.role);

test("only active stages move, even with interrupted working jobs",()=>{
  assert.deepEqual(moving(undefined),[]);
  assert.deepEqual(moving(mission("planning")),["Planner"]);
  for(const status of ["planned","paused","stopped","failed","ready","approved"]) {
    assert.deepEqual(moving(mission(status,"working")),[]);
  }
  assert.deepEqual(moving(mission("running","waiting","working")),["Builder 2"]);
});

test("later waves keep actual task IDs, work and integration state",()=>{
  const m=mission("running","done","done","working","working");
  assert.deepEqual(moving(m),["Builder 3","Builder 4"]);
  m.jobs[2].state="built";
  assert.deepEqual(moving(m),["Builder 4"]);
  assert.equal(villageStations(m)[1].state,"waiting");
  m.jobs[2].state="done";
  m.jobs[3].state="failed";
  assert.equal(villageStations(m)[2].work,"Task 4");
  assert.equal(villageStations(m)[2].state,"blocked");
  m.jobs[3].state="done";
  m.jobs.push({state:"working",title:"Follow-up",depends:[1,2,3,4]});
  assert.deepEqual(moving(m),["Builder 5"]);
  assert.equal(villageStations(m)[1].from,2);
});

test("a failed prerequisite blocks descendants but not independent tasks",()=>{
  const m=mission("running","failed","waiting","waiting","working");
  m.jobs[1].depends=[1];
  m.jobs[2].depends=[2];
  assert.deepEqual(taskStates(m),["blocked","blocked","blocked","working"]);
  assert.deepEqual(moving(m),["Builder 4"]);
});

test("QA receives the last builder's work and hands off to review",()=>{
  const m=mission("verifying","done","done","done","done");
  m.events=[{role:"Builder 3"},{role:"QA"}];
  assert.deepEqual(moving(m),["QA"]);
  assert.equal(villageStations(m)[3].from,1);
  m.checks=[{name:"Unit tests",status:"failed"}];
  m.status="reviewing";
  assert.equal(villageStations(m)[3].state,"blocked");
  assert.deepEqual(moving(m),["Reviewer"]);
  assert.equal(villageStations(m)[4].from,3);
  m.status="ready";
  m.verdict="Changes required";
  assert.equal(villageStations(m)[4].state,"blocked");
});

test("board replies clear only their own question",()=>{
  const question={id:"q",kind:"question",author:"Builder 3"};
  const other={...question,id:"other"};
  assert.deepEqual(unanswered([question,other,{kind:"reply",replyTo:"other"}]),[question]);
});

test("out-of-order waves hand off from the actual last worker",()=>{
  const m=mission("verifying","done","done","done","done");
  m.events=[4,3,2,1].map(id=>({role:"Builder "+id}));
  const stations=villageStations(m);
  assert.equal(stations[stations[3].from].role,"Builder 1");
});
