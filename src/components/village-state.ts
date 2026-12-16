import type { Mission } from "@/lib/missions";

type State = "idle" | "waiting" | "working" | "blocked" | "done" | "skipped";
export type Post = {
  id:string; author:string; time:number; kind:string; text:string; replyTo?:string;
};

export function unanswered(posts:Post[]) {
  const answered=new Set(posts.map(p=>p.replyTo));
  return posts.filter(p=>p.kind==="question"&&!answered.has(p.id));
}

// The worker uses one-based plan indices as permanent job IDs, even on retries.
export function taskStates(m:Mission):State[] {
  const states:State[]=[];
  for(const job of m.jobs) {
    if(job.state==="done") states.push("done");
    else if(job.state==="failed" || job.depends.some(id=>states[id-1]==="blocked")) states.push("blocked");
    else if(job.state==="working" && m.status==="running") states.push("working");
    else states.push("waiting"); // Includes built patches awaiting integration.
  }
  return states;
}

function workshops(ids:number[]) {
  const slots=[0,0];
  for(const id of ids.sort((a,b)=>a-b)) {
    const preferred=(id-1)%2;
    slots[slots[preferred]?1-preferred:preferred]=id;
  }
  return slots;
}

// Replay the worker's two-at-a-time selection. Two eligible IDs can have
// the same parity, so an off-map builder's ID alone cannot identify its home.
function plannedLocations(jobs:Mission["jobs"]) {
  const locations=new Map<number,number>();
  const ids=jobs.map((_,i)=>i+1);
  while(locations.size<jobs.length) {
    const wave=ids.filter(id=>!locations.has(id)&&jobs[id-1].depends.every(d=>locations.has(d))).slice(0,2);
    if(!wave.length) break;
    workshops(wave).forEach((id,i)=>{if(id) locations.set(id,i+1);});
  }
  return locations;
}

export function villageStations(m?:Mission) {
  const jobs=m?.jobs??[];
  const states=m?taskStates(m):[];
  const status=m?.status;
  const pending=m?"waiting":"idle";
  const planner:State=status==="planning"?"working":jobs.length?"done":status==="failed"?"blocked":pending;
  const reviewed=status==="ready"||status==="approved";
  const checks=m?.checks??[];
  const qa:State=status==="verifying"?"working":
    !checks.length?(reviewed||status==="reviewing"?"skipped":pending):
    checks.every(c=>c.status==="skipped")?"skipped":
    checks.every(c=>c.status==="passed")?"done":"blocked";
  const checkSummary=checks.map(c=>c.name+" · "+c.status).join(", ");
  const reviewer:State=status==="reviewing"?"working":
    reviewed?(m?.verdict==="Checks passed"||m?.verdict==="Review only"?"done":"blocked"):pending;

  // Keep both members of a wave visible while one waits for the other's patch.
  const priority={working:0,built:0,failed:1,waiting:2,done:3};
  // Dependencies can make a lower-numbered task finish in a later wave.
  const lastActivity=new Map(m?.events.map((event,i)=>[event.role,i]));
  const recent=(id:number)=>lastActivity.get("Builder "+id)??-1;
  const ids=jobs.map((_,i)=>i+1).sort((a,b)=>{
    const left=jobs[a-1],right=jobs[b-1];
    return priority[left.state]-priority[right.state] || (left.state==="done"?recent(b)-recent(a)||b-a:a-b);
  });
  const slots=workshops(ids.slice(0,2));
  const locations=plannedLocations(jobs);
  slots.forEach((id,i)=>{if(id) locations.set(id,i+1);});
  const builders=slots.map((id,i)=>{
    const job=jobs[id-1];
    const source=job?.depends.find(d=>slots.includes(d))??job?.depends[0];
    return {
      role:"Builder "+(id||i+1), state:states[id-1]??"idle",
      work:job?.title??"No task assigned", from:locations.get(source)??0,
    };
  });
  const lastBuilder=m?.events.findLast(event=>builders.some(b=>b.role===event.role));
  const handoff=builders.findIndex(b=>b.role===lastBuilder?.role);
  const lastWorkshop=handoff>=0?handoff+1:slots[1]?2:1;
  return [
    {role:"Planner",state:planner,work:m?.goal,from:0},
    ...builders,
    {role:"QA",state:qa,work:checkSummary||(qa==="skipped"?"No verification ran":"Verify combined work"),
      from:lastWorkshop},
    {role:"Reviewer",state:reviewer,work:m?.verdict||(qa==="skipped"?"Review combined work":"Review combined work and QA results"),
      from:qa==="skipped"?lastWorkshop:3},
  ];
}
