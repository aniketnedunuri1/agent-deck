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
      if(["./village-state","./village-map","./village-routes"].includes(name)) return next(name+".ts",context);
      if(["./village-world","./village-characters"].includes(name)) return next(name+".tsx",context);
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
  try { return await import("../src/components/mission-village.tsx"); }
  finally { hooks.deregister(); }
}

test("station, traveler and workshop inspect the same task and questions open separately",async()=>{
  const {ClassicVillage:Village}=await loadVillage();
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

// Resolve the same extensionless imports as Next for the pure route module.
const {registerHooks}=await import("node:module");
const routeHooks=registerHooks({
  resolve(name,context,next) {
    return next(["./village-map","./village-state"].includes(name)?name+".ts":name,context);
  },
});
const {villageFrame,villageRoutes}=await import("../src/components/village-routes.ts");
routeHooks.deregister();
const {STATION_ANCHORS,villagePath}=await import("../src/components/village-map.ts");

function assertTrip(route,from,to,pose="carry") {
  assert.equal(route.from,from);
  assert.equal(route.station,to);
  assert.ok(route.endsAt>route.startedAt);
  const path=villagePath(from,to);
  assert.deepEqual(route.legs.map(l=>l.end),path.slice(1));
  let elapsed=0;
  const total=route.legs.reduce((sum,l)=>sum+l.length,0);
  for(const [i,leg] of route.legs.entries()) {
    const a=path[i], b=path[i+1];
    const t=(elapsed+leg.length/2)/total;
    const frame=villageFrame(route,route.startedAt+t*(route.endsAt-route.startedAt));
    assert.equal(frame.pose,pose);
    assert.ok(Math.abs(frame.x-(a.x+b.x)/2)<=0.51);
    assert.ok(Math.abs(frame.y-(a.y+b.y)/2)<=0.51);
    assert.equal(frame.direction[0],b.y<a.y?"n":"s");
    if(b.x!==a.x) assert.equal(frame.direction[1],b.x<a.x?"w":"e");
    elapsed+=leg.length;
  }
  const {x,y,pose:arrived}=villageFrame(route,route.endsAt);
  assert.deepEqual({x,y},STATION_ANCHORS[to]);
  assert.equal(arrived,"work");
}

test("walk to first task, carry integrated work across workshops, bridge and review",()=>{
  const m=mission("running","working","waiting");
  m.jobs[1].depends=[1];
  let routes=villageRoutes(m,[],0);
  assertTrip(routes[1],0,1,"walk");
  m.jobs[0].state="built";
  m.jobs[1].state="working";
  routes=villageRoutes(m,[],2000,routes);
  assert.deepEqual(routes.slice(1,3).map(r=>villageFrame(r,2000).pose),["wait","wait"]);
  m.jobs[0].state="done";
  routes=villageRoutes(m,[],3000,routes);
  assertTrip(routes[2],1,2);
  m.status="verifying";
  assert.deepEqual(moving(m),[]);
  m.jobs[1].state="done";
  m.events.push({role:"Builder 2"},{role:"QA"});
  routes=villageRoutes(m,[],6000,routes);
  assertTrip(routes[3],2,3);
  m.status="reviewing";
  m.checks=[{name:"Unit",status:"failed"}];
  routes=villageRoutes(m,[],9000,routes);
  assert.equal(villageFrame(routes[3],9000).pose,"wait");
  assertTrip(routes[4],3,4);
  m.status="ready";
  m.verdict="Changes required";
  assert.equal(villageFrame(villageRoutes(m,[],9100,routes)[4],9100).pose,"wait");
  m.verdict="Checks passed";
  m.checks[0].status="passed";
  assert.ok(villageRoutes(m,[],9200,routes).every(r=>villageFrame(r,9200).pose==="idle"));
});

test("direct review uses the last completed builder and bypasses QA",()=>{
  const m=mission("reviewing","done","done");
  m.events=[{role:"Builder 2"},{role:"Builder 1"},{role:"Reviewer"}];
  const routes=villageRoutes(m,[],10);
  assertTrip(routes[4],1,4);
  assert.equal(villageFrame(routes[3],10).pose,"idle");
});

test("polls, logs and reduced motion do not replay a trip, retries and new missions can",()=>{
  const m={...mission("running","working"),id:"one",runId:"first"};
  let routes=villageRoutes(m,[],100);
  const first=routes[1];
  for(const time of [150,500,4000,9000]) {
    m.events.push({role:"Builder 1",time});
    routes=villageRoutes(structuredClone(m),[],time,routes);
    assert.equal(routes[1].endsAt,first.endsAt);
    assert.deepEqual(villageFrame(routes[1],time),villageFrame(first,time));
  }
  m.runId="retry";
  routes=villageRoutes(m,[],9100,routes);
  assertTrip(routes[1],0,1,"walk");
  assert.equal(routes[1].startedAt,9100);
  routes=villageRoutes(m,[],9200,routes,true);
  routes=villageRoutes(m,[],9300,routes);
  assert.equal(villageFrame(routes[1],9300).pose,"work");
  m.id="two";
  assertTrip(villageRoutes(m,[],9400,routes)[1],0,1,"walk");
});

test("a working builder displaced for several polls consumes only one journey per run",()=>{
  const m={...mission("running","working","waiting","done","working"),id:"one",runId:"first"};
  m.jobs.forEach((job,i)=>job.workshop=i%2+1);
  let routes=villageRoutes(m,[],0);
  assertTrip(routes[2],0,2,"walk");
  assert.equal(villageFrame(routes[2],5000).pose,"work");
  m.jobs[1].state="working";
  for(const now of [6000,7000]) {
    routes=villageRoutes(structuredClone(m),[],now,routes);
    assert.equal(routes[2].role,"Builder 2");
  }
  m.jobs[1].state="done";
  routes=villageRoutes(m,[],8000,routes);
  assert.equal(routes[2].role,"Builder 4");
  assert.equal(villageFrame(routes[2],8000).pose,"work");
  assert.deepEqual(routes[2].legs,[]);
  m.runId="second";
  assertTrip(villageRoutes(m,[],9000,routes)[2],0,2,"walk");
});

test("a parcel names the prerequisite even when another builder occupies its workshop",async()=>{
  const m=mission("running","done","done","working","working");
  m.jobs.forEach((job,i)=>job.workshop=i%2+1);
  m.jobs[3].depends=[1];
  const routes=villageRoutes(m,[],0);
  assert.equal(routes[1].role,"Builder 3");
  assert.equal(routes[2].role,"Builder 4");
  assertTrip(routes[2],1,2);
  assert.equal(routes[2].sourceRole,"Builder 1");
  const {Village}=await loadVillage();
  const {createElement}=await import("react");
  const {renderToStaticMarkup}=await import("react-dom/server");
  const html=renderToStaticMarkup(createElement(Village,{mission:m,posts:[],classic:false}));
  assert.match(html,/aria-label="Inspect Builder 4 · working · Task 4" aria-describedby="([^"]+)"[^>]*>.*?id="\1">From Builder 1</);
});

test("questions stop travel without changing task status or triggering a second trip",()=>{
  const m=mission("running","working","working");
  const q={author:"Builder 1",kind:"question",id:"q"};
  const posts=[q,{...q,id:"other"},{kind:"note",replyTo:"q"}];
  let routes=villageRoutes(m,[],0);
  routes=villageRoutes(m,posts,100,routes);
  assert.equal(routes[1].state,"working");
  assert.equal(villageFrame(routes[1],100).pose,"wait");
  assert.equal(villageFrame(routes[2],100).pose,"walk");
  posts.push({kind:"reply",replyTo:"other"});
  routes=villageRoutes(m,posts,200,routes);
  assert.deepEqual(routes[1].questions,[q]);
  posts.push({kind:"reply",replyTo:"q"});
  routes=villageRoutes(m,posts,300,routes);
  assert.equal(villageFrame(routes[1],300).pose,"work");
});

test("serial tasks in one workshop exchange a parcel locally, old questions stay at HQ",()=>{
  const m=mission("running","done","working");
  m.jobs[0].workshop=m.jobs[1].workshop=1;
  m.jobs[1].depends=[1];
  const q={author:"Builder 1",kind:"question",id:"old"};
  const routes=villageRoutes(m,[q],0);
  assert.deepEqual(routes[0].questions,[q]);
  assert.equal(new Set(routes.map(r=>r.role)).size,5);
  assert.equal(routes[1].role,"Builder 2");
  assert.equal(villageFrame(routes[1],0).pose,"carry");
  assert.equal(villageFrame(routes[1],routes[1].endsAt).pose,"work");
  assert.deepEqual(routes[1].legs,[]);
});

test("interrupted, blocked and replanning snapshots cancel stale work immediately",()=>{
  const m=mission("running","done","working");
  m.jobs[1].depends=[1];
  const before=villageRoutes(m,[],0);
  for(const change of [{stopping:true},{replanning:true},...["paused","stopped","failed"].map(status=>({status}))]) {
    const routes=villageRoutes({...m,...change},[],100,before);
    assert.equal(villageFrame(routes[2],100).pose,"wait");
    assert.equal(villageFrame(routes[0],100).pose,change.replanning?"work":"idle");
  }
  m.jobs[0].state="failed";
  assert.equal(villageRoutes(m,[],100,before)[2].state,"blocked");
});

test("live builders take precedence over pending merges when concurrency exceeds two",()=>{
  const m=mission("running","built","working","working");
  m.jobs.forEach((job,i)=>job.workshop=i%2+1);
  assert.deepEqual(moving(m),["Builder 3","Builder 2"]);
  m.pausing=true; // Pause drains running workers before the checkpoint.
  assert.deepEqual(moving(m),["Builder 3","Builder 2"]);
  m.status="paused";
  assert.deepEqual(moving(m),[]);
});

test("partial verification results do not report success after interruption",()=>{
  const m=mission("stopped","done");
  m.checks=[{name:"Unit",status:"passed"}];
  assert.equal(villageStations(m)[3].state,"waiting");
  m.checks.push({name:"Integration",status:"skipped"});
  m.status="reviewing";
  assert.equal(villageStations(m)[3].state,"blocked");
});

test("Living and Classic use the same mission, task roles and board questions",async()=>{
  const {Village}=await loadVillage();
  const {createElement}=await import("react");
  const {renderToStaticMarkup}=await import("react-dom/server");
  const m=mission("running","done","done","working","working");
  m.jobs[2].depends=[2];
  const posts=[
    {id:"old",kind:"question",author:"Builder 1",text:"Earlier wave?"},
    {id:"q",kind:"question",author:"Builder 3",text:"Which layout?"},
    {id:"other",kind:"question",author:"Builder 3",text:"Which size?"},
    {id:"r",kind:"reply",replyTo:"other",author:"User",text:"Small"},
  ];
  const original=structuredClone({m,posts});
  const render=classic=>renderToStaticMarkup(createElement(Village,{
    mission:m,posts,classic,active:false,setClassic(){},inspect(){},showQuestion(){},
  }));
  const living=render(false);
  assert.match(living,/aria-pressed="true">Living/);
  assert.match(living,/class="village-world" data-paused="true"/);
  assert.equal(living.match(/class="village-character"/g)?.length,5);
  assert.equal(living.match(/data-pose="wait" data-paused="true"/g)?.length,3);
  assert.match(living,/aria-label="Inspect Builder 3 · working · Task 3"/);
  assert.match(living,/aria-label="Inspect Builder 4 · working · Task 4"/);
  assert.match(living,/aria-label="Zoom in"/);
  assert.match(living,/aria-label="Zoom out"/);
  assert.match(living,/Earlier wave\?/);
  assert.match(living,/Which layout\?/);
  assert.doesNotMatch(living,/Which size\?/);
  const classic=render(true);
  assert.match(classic,/aria-pressed="true">Classic/);
  assert.match(classic,/class="village-window"/);
  assert.match(classic,/aria-label="Inspect Builder 3"/);
  assert.match(classic,/Which layout\?/);
  assert.doesNotMatch(classic,/village-world|living-viewport/);
  assert.equal(render(false),living);
  assert.deepEqual({m,posts},original);
});
