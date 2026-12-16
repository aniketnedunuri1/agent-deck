import { agentStream, jobActivity } from "./agent-runner.mjs";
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

test("setup failure blocks QA independently of a passing reviewer",()=>{
  const m=mission("ready","done");
  m.checks=[{name:"Dependencies",status:"failed"}];
  m.verdict="Setup blocked";
  m.review="VERDICT: PASS\nNo code defects.";
  const stations=villageStations(m);
  assert.equal(stations[3].state,"blocked");
  assert.equal(stations[4].state,"done");
  assert.match(stations[4].work,/PASS/);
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
async function loadVillage(trace=false) {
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
  try { return trace?await import("../src/components/mission-trace.tsx"):await import("../src/components/mission-village.tsx"); }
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
  const before=villageFrame(routes[1],100);
  routes=villageRoutes(m,posts,100,routes);
  assert.equal(routes[1].state,"working");
  assert.equal(villageFrame(routes[1],100).pose,"wait");
  assert.equal(villageFrame(routes[2],100).pose,"walk");
  posts.push({kind:"reply",replyTo:"other"});
  routes=villageRoutes(m,posts,200,routes);
  assert.deepEqual(routes[1].questions,[q]);
  posts.push({kind:"reply",replyTo:"q"});
  routes=villageRoutes(m,posts,300,routes);
  assert.deepEqual(villageFrame(routes[1],300),before);
  assert.equal(villageFrame(routes[1],routes[1].endsAt).pose,"work");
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
  const waitingTags=[...living.matchAll(/<svg [^>]*data-pose="wait"[^>]*>/g)];
  assert.equal(waitingTags.length,3);
  for(const [tag] of waitingTags) assert.match(tag,/data-paused="true"/);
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

test("interrupted review preserves passed QA only after this run's checks",()=>{
  const m=mission("reviewing","done");
  m.checks=[{name:"Unit",status:"passed"}];
  m.events=[{role:"QA"},{role:"Reviewer"}];
  for(const change of [{stopping:true},{status:"failed"},{status:"stopped"}]) {
    const stations=villageStations({...m,...change});
    assert.equal(stations[3].state,"done");
    assert.equal(stations[4].state,"waiting");
  }
  m.status="failed";
  m.runId="retry";
  m.events.push({role:"QA"});
  assert.equal(villageStations(m)[3].state,"waiting");
  m.events.push({role:"Reviewer"});
  assert.equal(villageStations(m)[3].state,"done");
  m.checks.push({name:"Integration",status:"failed"});
  assert.equal(villageStations(m)[3].state,"blocked");
});

test("map visibility controls animation independently of questions across live switches",async t=>{
  const {Village}=await loadVillage();
  const {createElement,useState}=await import("react");
  const {flushSync}=await import("react-dom");
  const {DOMImplementation}=await import("@xmldom/xmldom");
  // Mount React in memory. Supply only the host APIs used by this view.
  const doc=new DOMImplementation().createDocument("http://www.w3.org/1999/xhtml","div",null);
  const container=doc.documentElement;
  const clicks=new EventTarget();
  container.addEventListener=(type,listener,capture)=>{
    if(type==="click"&&!capture) clicks.addEventListener(type,listener);
  };
  doc.addEventListener=doc.removeEventListener=()=>{};
  for(const name of ["createElement","createElementNS"]) {
    const create=doc[name].bind(doc);
    doc[name]=(...args)=>Object.assign(create(...args),{style:{setProperty(){}},addEventListener(){}});
  }
  const targets=new Map();
  class IntersectionObserver {
    constructor(callback){this.callback=callback;}
    observe(el){targets.set(el,this.callback);}
    disconnect(){for(const [el,cb] of targets)if(cb===this.callback)targets.delete(el);}
  }
  const media=Object.assign(new EventTarget(),{matches:false});
  const frames=new Set();
  const globals={
    document:doc,window:{document:doc,HTMLIFrameElement:class {},matchMedia:()=>media,IntersectionObserver},
    IntersectionObserver,
    requestAnimationFrame:cb=>{frames.add(cb);return cb;},cancelAnimationFrame:cb=>frames.delete(cb),
  };
  Object.assign(globalThis,globals);
  const {createRoot}=await import("react-dom/client");
  const root=createRoot(container);
  const posts=[{kind:"question",author:"Builder 1",id:"q",text:"Which layout?"}];
  const m=mission("running","working","working");
  const opened=[];
  function Overview({current=m}){
    const [classic,setClassic]=useState(false);
    return createElement(Village,{classic,setClassic,mission:current,posts,inspect:role=>opened.push(role),showQuestion:id=>opened.push(id)});
  }
  t.after(async()=>{
    root.unmount();
    // Let React finish queued work before removing its host environment.
    await new Promise(resolve=>setImmediate(resolve));
    for(const key of Object.keys(globals))delete globalThis[key];
  });
  flushSync(()=>root.render(createElement(Overview)));
  const find=name=>container.getElementsByClassName(name).item(0);
  const click=target=>flushSync(()=>{
    const event=new Event("click");
    Object.defineProperty(event,"target",{value:target});
    clicks.dispatchEvent(event);
  });
  const switchTo=name=>click(Array.from(container.getElementsByTagName("button")).find(b=>b.textContent===name));
  const scroll=visible=>flushSync(()=>{
    for(const [el,notify] of targets)notify([{target:el,isIntersecting:visible||el===find("living-shell")}]);
  });
  const paused=()=>find("village-world").getAttribute("data-paused");
  scroll(true);
  assert.equal(paused(),"false");
  assert.ok(frames.size);
  scroll(false);
  assert.ok(find("living-question"));
  assert.equal(paused(),"true");
  assert.equal(frames.size,0);
  scroll(true);
  assert.equal(paused(),"false");
  switchTo("Classic");
  assert.deepEqual([...targets.keys()],[find("village-window")]);
  click(find("station"));
  switchTo("Living");
  assert.deepEqual([...targets.keys()],[find("living-viewport")]);
  scroll(true);
  assert.equal(paused(),"false");
  assert.equal(frames.size,0);
  click(find("living-question"));
  click(find("living-sign"));
  assert.deepEqual(opened,["Planner","q","Planner"]);
  flushSync(()=>{media.matches=true;media.dispatchEvent(new Event("change"));});
  assert.equal(paused(),"true");
  const current=mission("running","working","working");
  for(const job of current.jobs)job.activity={kind:"testing",marker:2};
  flushSync(()=>root.render(createElement(Overview,{current})));
  const viewport=find("living-viewport");
  const positions=[];
  viewport.scrollTo=(x,y)=>positions.push([x,y]);
  switchTo("Expand");
  assert.equal(find("living-shell").getAttribute("data-expanded"),"true");
  switchTo("Collapse");
  assert.equal(find("living-shell").getAttribute("data-expanded"),"false");
  assert.deepEqual(positions,[[0,0],[0,0]]);
  assert.equal(container.getElementsByClassName("living-away").length,2);
  assert.equal(container.getElementsByClassName("living-landmark").length,3);
  assert.equal(frames.size,0);
  switchTo("Workshop 1");
  switchTo("Builder 2 · testing");
  click(find("living-query"));
  assert.deepEqual(opened.slice(-3),["Builder 1","Builder 2","q"]);
  switchTo("Classic");
  assert.equal(find("living-away"),null);
  assert.equal(find("living-activities"),null);
});

function streamFixture(agent,events) {
  const kinds=[],limits=[],results=[],usage=[];
  const decode=agentStream(agent,{
    onActivity:kind=>kinds.push(kind),onLimit:v=>limits.push(v),
    onResult:v=>results.push(v),onUsage:v=>usage.push(v),
  });
  const text="bad line\n"+events.map(e=>JSON.stringify(e)).join("\n");
  for(let i=0;i<text.length;i+=7)decode(text.slice(i,i+7));
  decode("\n");
  return {kinds,limits,results,usage};
}

test("Codex JSONL keeps tool details private, handles chunking and ignores late completions",()=>{
  const command={type:"command_execution",id:"a",command:"/bin/zsh -lc 'cd /private/path && rg secret src'"};
  const started=item=>({type:"item.started",item});
  const completed=item=>({type:"item.completed",item});
  const {kinds,usage}=streamFixture("codex",[
    started(command),started(command),
    completed({type:"file_change",id:"b",changes:[{path:"private"}]}),
    completed({...command,aggregated_output:"sensitive"}),
    started({...command,id:"c",command:"npm run test:unit"}),
    completed({type:"mcp_tool_call",id:"d",tool:"read_file",arguments:{path:"private"}}),
    completed({type:"mcp_tool_call",id:"e",tool:"exec_command",arguments:{cmd:"git branch"}}),
    completed({type:"agent_message",text:"npm test"}),{type:"turn.completed",usage:{output_tokens:10}},
  ]);
  assert.deepEqual(kinds,["reading","editing","testing","reading","terminal"]);
  assert.deepEqual(usage,[{output_tokens:10}]);
});

test("Claude tool blocks preserve limit and result events without exposing inputs",()=>{
  const tool=(id,name,command)=>({type:"tool_use",id,name,input:{command,path:"private"}});
  const assistant=content=>({type:"assistant",message:{content}});
  const first=tool("1","Grep");
  const result={type:"result",result:"report",usage:{input_tokens:7},total_cost_usd:1};
  const {kinds,limits,results}=streamFixture("claude",[
    assistant([first,{type:"text",text:"npm test"},tool("2","Edit")]),
    {type:"rate_limit_event",rate_limit_info:{status:"allowed"}},
    assistant([first,tool("3","Bash","apply_patch <<'PATCH'"),tool("4","Bash","python3 -m pytest"),
      tool("5","Bash","git diff -- private"),tool("6","Bash","npm install")]),result,
  ]);
  assert.deepEqual(kinds,["reading","editing","editing","testing","reading","terminal"]);
  assert.deepEqual(limits,[{status:"allowed"}]);
  assert.deepEqual(results,[result]);
});

test("activity writes are bounded, coalesced, private and cancelled on finish",t=>{
  t.mock.timers.enable({apis:["setTimeout","Date"],now:100});
  const job={state:"working"};
  const saved=[];
  const activity=jobActivity(job,()=>saved.push(structuredClone(job.activity)));
  activity.update("raw command");
  activity.update("reading");
  activity.update("editing");
  activity.update("testing");
  assert.equal(saved.length,1);
  t.mock.timers.tick(2500);
  activity.update("testing");
  t.mock.timers.tick(3000);
  assert.deepEqual(saved,[{kind:"reading",marker:100},{kind:"testing",marker:2600}]);
  activity.update("terminal");
  activity.update("editing");
  activity.close();
  t.mock.timers.tick(5000);
  assert.equal(saved.length,3);
  assert.deepEqual(job,{state:"working"});
});

test("activity follows the assigned workshop across polls and redirects on the road",()=>{
  const m=mission("running","done","done","working","working");
  m.jobs[2].depends=[2];
  for(const job of m.jobs.slice(2))job.activity={kind:"reading",marker:1};
  let routes=villageRoutes(m,[],0);
  const first=routes[1];
  assert.equal(first.role,"Builder 3");
  assert.equal(first.sourceRole,"Builder 2");
  assert.equal(villageFrame(first,20).pose,"carry");
  assert.equal(villageFrame(first,first.handoffEnd+10).pose,"walk");
  assert.notDeepEqual(first.destination,routes[2].destination);
  assert.equal(first.destination.y,routes[2].destination.y);
  const time=first.handoffEnd+150;
  m.jobs[2].activity.marker++;
  routes=villageRoutes(structuredClone(m),[],time,routes);
  assert.equal(routes[1].legs,first.legs);
  m.jobs[2].activity.kind="testing";
  routes=villageRoutes(m,[],time,routes);
  assert.deepEqual(villageFrame(routes[1],time),villageFrame(first,time));
  const arrived=routes[1].destination;
  assert.notDeepEqual(arrived,first.destination);
  m.jobs[2].activity.kind="terminal";
  routes=villageRoutes(m,[],routes[1].endsAt+1,routes);
  assert.deepEqual(routes[1].legs[0].start,arrived);
  const terminal=routes[1].destination;
  m.jobs[2].activity.kind="editing";
  routes=villageRoutes(m,[],routes[1].endsAt+1,routes);
  assert.deepEqual(routes[1].legs[0].start,terminal);
  assert.deepEqual(routes[1].destination,STATION_ANCHORS[1]);
  assert.equal(routes[1].legs.every(l=>!l.carry),true);
});

test("hidden snapshots, questions, stops and legacy jobs don't replay activity",()=>{
  const m=mission("running","working");
  m.jobs[0].activity={kind:"testing",marker:1};
  let routes=villageRoutes(m,[],10,[],true);
  assert.equal(routes[1].legs.length,0);
  assert.notDeepEqual(routes[1].destination,STATION_ANCHORS[1]);
  routes=villageRoutes(m,[{author:"Builder 1",kind:"question",id:"q"}],20,routes);
  assert.equal(villageFrame(routes[1],20).pose,"wait");
  routes=villageRoutes(m,[],30,routes);
  assert.equal(villageFrame(routes[1],30).pose,"work");
  for(const status of ["stopped","paused","failed"]){
    const r=villageRoutes({...m,status},[],40,routes)[1];
    assert.equal(r.activity,undefined);
    assert.equal(r.legs.length,0);
  }
  delete m.jobs[0].activity;
  assertTrip(villageRoutes(m,[],50)[1],0,1,"walk");
});

test("collisions keep the displaced worker in its visual slot after its partner leaves",()=>{
  const m=mission("running","waiting","working","waiting","working");
  m.jobs.forEach(j=>{j.workshop=2;j.activity={kind:"reading",marker:1};});
  let routes=villageRoutes(m,[],0);
  assert.equal(routes[1].role,"Builder 4");
  const trip=routes[1].legs;
  for(const [i,state] of [[1,"done"],[2,"working"],[2,"done"],[0,"working"]]){
    m.jobs[i].state=state;
    routes=villageRoutes(structuredClone(m),[],300,routes);
    assert.equal(routes[1].role,"Builder 4");
    assert.equal(routes[1].legs,trip);
    assert.equal(new Set(routes.map(r=>r.role)).size,5);
    assert.notDeepEqual(routes[1].destination,routes[2].destination);
  }
  assert.equal(routes[2].role,"Builder 1");
});

test("a question holds an exact road position through polls and redirects on reply",()=>{
  const m=mission("running","working");
  const q={author:"Builder 1",kind:"question",id:"q"};
  m.jobs[0].activity={kind:"reading",marker:1};
  let routes=villageRoutes(m,[],0);
  const at=routes[1].handoffEnd+220;
  const frame=villageFrame(routes[1],at);
  assert.equal(frame.pose,"walk");
  routes=villageRoutes(m,[q],at,routes);
  m.jobs[0].activity.kind="terminal";
  routes=villageRoutes(m,[q],at+5000,routes);
  assert.deepEqual(villageFrame(routes[1],at+6000),{...frame,pose:"wait"});
  const answered=[q,{kind:"reply",replyTo:"q"}];
  routes=villageRoutes(m,answered,at+6500,routes,true,true);
  routes=villageRoutes(m,answered,at+7000,routes);
  assert.equal(routes[1].startedAt,at+7000);
  assert.deepEqual(villageFrame(routes[1],at+7000),frame);
  assert.equal(routes[1].activity,"terminal");
  assert.equal(villageFrame(routes[1],routes[1].endsAt).pose,"work");
});

test("tool groups are private, bounded, isolated and retained after close",t=>{
  t.mock.timers.enable({apis:["setTimeout","Date"],now:123});
  const builder=[],planner=[],job={state:"working"};
  let writes=0;
  const a=jobActivity(job,()=>writes++,builder);
  const b=jobActivity(undefined,()=>writes++,planner);
  const codex=agentStream("codex",{onActivity:a.update});
  const claude=agentStream("claude",{onActivity:b.update});
  for(const id of ["1","2","1"]) {
    const item={id,type:"command_execution",command:"rg private /secret",aggregated_output:"private"};
    codex(JSON.stringify({type:"item.started",item})+"\n"+JSON.stringify({type:"item.completed",item})+"\n");
    claude(JSON.stringify({type:"assistant",message:{content:[{type:"tool_use",id,name:"Read",input:{path:"secret"}}]}})+"\n");
  }
  assert.deepEqual(builder,[{time:123,operation:"search",count:2}]);
  assert.deepEqual(planner,[{time:123,operation:"read",count:2}]);
  for(let i=0;i<60;i++)a.update(i%2?"testing":"editing","private");
  assert.equal(builder.length,24);
  assert.equal(writes,2);
  a.close();b.close();
  a.update("reading");
  t.mock.timers.tick(10000);
  assert.equal(writes,2);
  assert.equal(job.activity,undefined);
  assert.deepEqual(builder.at(-1),{time:123,operation:"test",count:1});
  assert.doesNotMatch(JSON.stringify([builder,planner]),/private|secret|command|path/);
});

test("MissionTrace renders offscreen jobs and exact-role events without leaking prompts",async()=>{
  const {MissionTrace}=await loadVillage(true);
  const {createElement}=await import("react");
  const {renderToStaticMarkup}=await import("react-dom/server");
  const m=mission("running","working","working","done");
  m.edits={0:["other.ts"],2:["own.ts"]};
  m.traces={"Builder 1":[{operation:"search",count:8,time:50}],"Builder 3":[{operation:"test",count:4,time:100}]};
  m.events=[{role:"Planner",text:"private",time:1,phase:"start"},{role:"QA",text:"Lint\npassed\nprivate",time:2},
    {role:"Reviewer",text:"private",time:3,phase:"result"}];
  const render=role=>renderToStaticMarkup(createElement(MissionTrace,{mission:m,role}));
  const html=render("Builder 3");
  for(const part of ["Task 3","done","own.ts","Run tests","4 calls","<time"])assert.ok(html.includes(part));
  assert.doesNotMatch(html,/other.ts|Search|private|Task 1/);
  assert.match(render("Planner"),/Start planning/);
  assert.match(render("Reviewer"),/Review returned/);
  assert.match(render("QA"),/Lint · passed/);
  assert.doesNotMatch(render("QA"),/private|Run tests/);
  assert.match(render("Builder 2"),/No tool history/);
});

test("Terminal and both Archive visitors have separate label bands at narrow widths",async()=>{
  const {Village}=await loadVillage();
  const {createElement}=await import("react");
  const {renderToStaticMarkup}=await import("react-dom/server");
  const m=mission("running","working","working");
  for(const j of m.jobs)j.activity={kind:"reading",marker:1};
  const html=renderToStaticMarkup(createElement(Village,{mission:m,posts:[],classic:false}));
  assert.match(html,/Village locations/);
  const terminal=Number(html.match(/top:([\d.]+)%">Terminal<\/span>/)?.[1]);
  const visitors=[...html.matchAll(/class="living-person" style="[^"]*top:([\d.]+)%[^"]*"[^>]*aria-label="Builder [12]"/g)];
  assert.equal(visitors.length,2);
  for(const width of [680,740,825]){
    const font=Math.max(11,width*.0145);
    const labelHeight=font*1.25+6;
    for(const [,top] of visitors) {
      const gap=(terminal-Number(top))/100*width*9/16;
      assert.ok(gap>labelHeight+font*2.5+8);
      assert.ok(gap+labelHeight<312/1344*width-width*.084);
    }
  }
});

test("retries remove unfinished traces and keep completed workers and original logs",async()=>{
  const {prepareMissionTrace}=await import("../src/lib/missions.ts");
  const {MissionTrace}=await loadVillage(true);
  const {createElement}=await import("react");
  const {renderToStaticMarkup}=await import("react-dom/server");
  const m=mission("running","done","failed","built");
  const group=[{time:1,count:2,operation:"edit"}];
  m.traces={"Builder 1":group,"Builder 2":group,"Builder 3":group,Planner:group,Reviewer:group};
  m.events=[{role:"Builder 2",phase:"result",text:"old",time:2}];
  prepareMissionTrace(m);
  assert.deepEqual(m.traces,{"Builder 1":group,"Builder 3":group,Planner:group});
  assert.equal(m.events.length,1);
  const html=renderToStaticMarkup(createElement(MissionTrace,{mission:m,role:"Builder 2"}));
  assert.doesNotMatch(html,/report returned|Apply edit/);
});

test("displaced builders retain a frozen trip until visible and answered",()=>{
  for (const replyWhileAway of [false,true]) {
    const m={...mission("running","working","waiting","done","working"),id:"one",runId:"first"};
    m.jobs.forEach((job,i)=>job.workshop=i%2+1);
    const worker=m.jobs[3];
    worker.activity={kind:"reading",marker:1};
    const q={author:"Builder 4",kind:"question",id:"q"};
    const answered=[q,{kind:"reply",replyTo:q.id}];
    let routes=villageRoutes(m,[],0);
    const at=routes[2].handoffEnd+220;
    const frame=villageFrame(routes[2],at);
    assert.equal(frame.pose,"walk");
    routes=villageRoutes(m,[q],at,routes);
    m.jobs[1].state="working";
    worker.activity.kind="terminal";
    for (let i=1;i<=10;i++) {
      routes=villageRoutes(structuredClone(m),i>1 && replyWhileAway ? answered : [q],at+i*1000,routes);
      assert.equal(routes[2].role,"Builder 2");
      assert.equal(routes[0].displaced.size,1);
      assert.equal("displaced" in [...routes[0].displaced.values()][0],false);
    }
    const later=at+12000;
    assert.equal(villageRoutes({...m,runId:"retry"},[],later,routes)[0].displaced.size,0);
    worker.state="done";
    assert.equal(villageRoutes(m,[],later,routes)[0].displaced.size,0);
    worker.state="working";
    m.jobs[1].state="done";
    if (!replyWhileAway) {
      routes=villageRoutes(m,[q],later,routes);
      assert.deepEqual(villageFrame(routes[2],later+500),{...frame,pose:"wait"});
    }
    routes=villageRoutes(m,answered,later+1000,routes);
    assert.equal(routes[0].displaced.size,0);
    assert.equal(routes[2].role,"Builder 4");
    assert.deepEqual(villageFrame(routes[2],later+1000),frame);
    assert.equal(routes[2].activity,"terminal");
    assert.deepEqual(villageFrame(routes[2],routes[2].endsAt),{...routes[2].destination,pose:"work",direction:"se"});
  }
});

test("a stationary parcel stays at its delivery workshop after an opposite-slot return",()=>{
  const m=mission("running","working","waiting","done","working");
  m.jobs.forEach((job,i)=>job.workshop=i===0?1:2);
  m.jobs[3].depends=[3];
  m.jobs[3].activity={kind:"reading",marker:1};
  const q={author:"Builder 4",kind:"question",id:"q"};
  const answered=[q,{kind:"reply",replyTo:q.id}];
  let routes=villageRoutes(m,[],0);
  const original=routes[2];
  const parcel={...STATION_ANCHORS[2],pose:"carry",direction:"se"};
  assert.deepEqual(villageFrame(original,200),parcel);
  routes=villageRoutes(m,[q],200,routes);
  m.jobs[1].state="working";
  routes=villageRoutes(m,[q],1000,routes);
  assert.equal(routes[2].role,"Builder 2");
  m.jobs[0].state="done";
  for(const now of [2000,3000,4000]) {
    routes=villageRoutes(structuredClone(m),[q],now,routes,now===3000,now===3000);
    const worker=routes[1];
    assert.equal(worker.role,"Builder 4");
    assert.deepEqual(villageFrame(worker,now),{...parcel,pose:"wait"});
    assert.equal(worker.from,2);
    assert.equal(worker.sourceRole,"Builder 3");
    assert.equal(worker.destination,original.destination);
    assert.equal(worker.heldAt,200);
    assert.equal(worker.handoffEnd,600);
    assert.equal(worker.endsAt,original.endsAt);
  }
  // A refreshed prerequisite location must not replace the original parcel.
  m.jobs[2].workshop=1;
  assert.equal(villageStations(m,routes[0].slots)[1].from,1);
  for(const now of [5000,5200,5399]) {
    routes=villageRoutes(m,answered,now,routes);
    assert.deepEqual(villageFrame(routes[1],now),parcel);
  }
  const worker=routes[1];
  assert.equal(worker.handoffEnd,5400);
  assert.deepEqual(worker.legs[0].start,STATION_ANCHORS[2]);
  assert.equal(villageFrame(worker,5400).pose,"walk");
  assert.deepEqual(worker.destination,{x:1056,y:312});
  assert.deepEqual(villageFrame(worker,worker.endsAt),{...worker.destination,pose:"work",direction:"se"});
});

test("shell activity distinguishes quoted examples and discarded output from real actions",()=>{
  const cases=[
    ['echo "a; npm test"',"terminal"],
    ["echo 'hello && apply_patch | touch file'","terminal"],
    [`/bin/zsh -lc 'echo "a; npm test"'`,"terminal"],
    [String.raw`/bin/bash -lc "echo \"a; touch private\""`,"terminal"],
    ["echo 'unterminated; npm test","terminal"],
    ["echo ok > /dev/null 2>&1","terminal"],
    ["rg foo >/dev/null& wait","reading"],
    ["echo ok > /dev/null< input","terminal"],
    ['rg foo >"/dev/null"& wait',"reading"],
    ["echo ok > '/dev/null'< input","terminal"],
    ["echo ok > /dev/null.log< input","editing"],
    ["rg foo > results& wait","editing"],
    ["echo ok 2> errors","terminal"],
    ["cat private 2>> /dev/null","reading"],
    ["rg 'text > file; npm test' src > /dev/null","reading"],
    [`/bin/zsh -lc 'cd repo && git diff > /dev/null 2>&1'`,"reading"],
    ["echo ok > file","editing"],
    ["apply_patch <<'PATCH'\n+echo hi; npm test\nPATCH","editing"],
    [`/bin/bash -lc 'echo "example; touch x" && npm test > /dev/null'`,"testing"],
  ];
  const codex=cases.map(([command],i)=>({type:"item.started",item:{type:"command_execution",command,id:String(i)}}));
  const content=cases.map(([command],i)=>({type:"tool_use",id:String(i),name:"Bash",input:{command}}));
  const expected=cases.map(([,kind])=>kind);
  assert.deepEqual(streamFixture("codex",codex).kinds,expected);
  assert.deepEqual(streamFixture("claude",[{type:"assistant",message:{content}}]).kinds,expected);
});
