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
  assert.deepEqual(moving({...mission("running","done"),replanning:true}),["Planner"]);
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

test("later waves receive work from both vacated workshops",()=>{
  const m=mission("running","done","done","working","working");
  m.jobs[2].depends=[2];
  m.jobs[3].depends=[1];
  const builders=villageStations(m).slice(1,3);
  assert.deepEqual(builders.map(b=>[b.role,b.from]),[["Builder 3",2],["Builder 4",1]]);

  // Builders 1 and 3 shared the first wave, putting 3 in workshop two.
  m.jobs[1].depends=[1];
  m.jobs[1].state="working";
  m.jobs[2].depends=[];
  m.jobs[2].state="done";
  m.jobs[3].depends=[3];
  assert.equal(villageStations(m).find(b=>b.role==="Builder 4").from,2);
});

test("parallel handoffs cross workshops and preserve the new homes for later waves",()=>{
  const m=mission("running","done","done","working","working","waiting");
  m.jobs[2].depends=[1];
  m.jobs[3].depends=[2];
  m.jobs[4].depends=[3];
  const routes=()=>villageStations(m).slice(1,3).map(b=>[b.role,b.from]);
  assert.deepEqual(routes(),[["Builder 4",2],["Builder 3",1]]);
  m.jobs[2].state="done";
  m.jobs[3].state="done";
  m.jobs[4].state="working";
  assert.deepEqual(routes()[0],["Builder 5",2]);
});

test("completion order cannot displace a solo builder or move its prerequisite",()=>{
  const m=mission("running","working","working","waiting");
  m.jobs[2].depends=[1];
  const routes=()=>villageStations(m).slice(1,3).map(b=>[b.role,b.from]);
  assert.deepEqual(routes(),[["Builder 1",0],["Builder 2",0]]);
  m.jobs[0].state=m.jobs[1].state="done";
  m.jobs[2].state="working";
  for(const order of [[1,2],[2,1]]) {
    m.events=order.map(id=>({role:"Builder "+id}));
    assert.deepEqual(routes(),[["Builder 1",0],["Builder 3",1]]);
  }
  m.events.push({role:"Builder 3"});
  m.jobs[2].state="done";
  m.status="verifying";
  assert.equal(villageStations(m)[3].from,2);
});

test("review without verification bypasses QA and never reports checks passed",()=>{
  const m=mission("reviewing","done");
  m.resolvedMode="code";
  for(const status of ["reviewing","ready","approved"]) {
    m.status=status;
    const stations=villageStations(m);
    assert.equal(stations[3].state,"skipped");
    assert.equal(stations[4].from,1);
    m.checks=[];
  }
  m.resolvedMode="testing";
  m.checks=[{name:"Tests",status:"skipped"}];
  assert.equal(villageStations(m)[3].state,"skipped");
  m.checks[0].status="passed";
  assert.equal(villageStations(m)[3].state,"done");
  assert.equal(villageStations(m)[4].from,3);
});

// Load the client component in Node without starting Next or a mission worker.
async function loadVillage() {
  const {registerHooks}=await import("node:module");
  const {readFileSync}=await import("node:fs");
  const {default:ts}=await import("typescript");
  const hooks=registerHooks({
    resolve(name,context,next) {
      if(name==="./party") return next("./party.tsx",context);
      if(name==="./village-state") return next("./village-state.ts",context);
      if(name.startsWith("@/lib/")) {
        return next("../lib/"+name.slice(6)+(name.endsWith(".json")?"":".ts"),context);
      }
      return next(name,context);
    },
    load(url,context,next) {
      if(url.endsWith(".css")) return {shortCircuit:true,format:"module",source:""};
      if(url.endsWith(".json")) return {shortCircuit:true,format:"module",source:"export default "+readFileSync(new URL(url),"utf8")};
      if(!url.endsWith(".tsx")) return next(url,context);
      const {outputText}=ts.transpileModule(readFileSync(new URL(url),"utf8"),{
        compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022},
      });
      return {shortCircuit:true,format:"module",source:outputText};
    },
  });
  try { return (await import("../src/components/mission-village.tsx")).Village; }
  finally { hooks.deregister(); }
}

test("station, traveler and workshop inspect the same task and questions open separately",async()=>{
  const Village=await loadVillage();
  const {renderToStaticMarkup}=await import("react-dom/server");
  const inspected=[],opened=[];
  const props={
    mission:mission("running","done","done","working","working"),
    posts:[{kind:"question",author:"Builder 3",id:"q3",text:"Which view?"}],
    inspect:role=>inspected.push(role),showQuestion:id=>opened.push(id),
  };
  props.mission.jobs[2].depends=[2];
  const tree=Village(props);
  const html=renderToStaticMarkup(tree);
  assert.match(html,/<button[^>]*class="station"[^>]*><span>Builder 3<\/span>/);
  const [building,traveler,label,question]=tree.props.children.props.children[1].props.children;
  assert.equal(traveler.props["aria-label"],"Builder 3");
  assert.equal(traveler.props["data-moving"],true);
  assert.equal(traveler.props.style["--from-x"],"48.75%");
  for(const control of [building,traveler,label]) {
    assert.equal(control.type,"button");
    assert.equal(control.props.disabled,false);
    control.props.onClick();
  }
  question.props.onClick();
  assert.deepEqual(inspected,Array(3).fill("Builder 3"));
  assert.deepEqual(opened,["q3"]);
  const idle=renderToStaticMarkup(Village({...props,mission:undefined,posts:[]}));
  assert.equal(idle.match(/<button[^>]*class="station"[^>]*disabled/g)?.length,5);
});

test("retry pairings keep the dependent builder across the road through integration",()=>{
  const m=mission("running","done","working","working");
  m.jobs[2].depends=[1];
  for(const pinned of [false,true]){
    if(pinned)m.jobs.forEach((j,i)=>j.workshop=[1,1,2][i]);
    for(const [a,b] of [["working","working"],["failed","working"],["built","built"],["done","built"]]){
      m.jobs[1].state=a;
      m.jobs[2].state=b;
      const stations=villageStations(m);
      assert.equal(stations[2].role,"Builder 3");
      assert.equal(stations[2].from,1);
    }
  }
});
