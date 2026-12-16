import type { Mission } from "@/lib/missions";

type State = "idle" | "waiting" | "working" | "blocked" | "done" | "skipped";
export type Post = {
  id:string; author:string; time:number; kind:string; text:string; replyTo?:string;
};

export function unanswered(posts:Post[]) {
  const answered=new Set(posts.filter(p=>p.kind==="reply").map(p=>p.replyTo));
  return posts.filter(p=>p.kind==="question"&&!answered.has(p.id));
}

// The worker uses one-based plan indices as permanent job IDs, even on retries.
export function taskStates(m:Mission):State[] {
  const states:State[]=[];
  for(const job of m.jobs) {
    if(job.state==="done") states.push("done");
    else if(job.state==="failed" || job.depends.some(id=>states[id-1]==="blocked")) states.push("blocked");
    else if(job.state==="working" && m.status==="running" && !m.stopping && !m.replanning
      && job.depends.every(id=>states[id-1]==="done")) states.push("working");
    else states.push("waiting"); // Includes built patches awaiting integration.
  }
  return states;
}

// Trust recorded workshops. Simulate two-slot waves for older plans and
// unassigned jobs, since two eligible IDs can have the same parity.
function plannedLocations(jobs:Mission["jobs"]) {
  const locations=new Map<number,number>();
  const ids=jobs.map((_,i)=>i+1);
  while(locations.size<jobs.length) {
    const wave=ids.filter(id=>!locations.has(id)&&jobs[id-1].depends.every(d=>locations.has(d))).slice(0,2);
    if(!wave.length) break;
    // Prefer the usual odd/even placement on ties. A job can receive
    // work from any prerequisite in the opposite workshop.
    const handoffs=(first:number)=>wave.filter((id,i)=>{
      const opposite=i===0?3-first:first;
      return jobs[id-1].depends.some(d=>locations.get(d)===opposite);
    }).length;
    const preferred=wave[0]%2?1:2;
    const first=handoffs(3-preferred)>handoffs(preferred)?3-preferred:preferred;
    locations.set(wave[0],jobs[wave[0]-1].workshop??first);
    if(wave[1]) locations.set(wave[1],jobs[wave[1]-1].workshop??3-first);
  }
  return locations;
}

export function villageStations(m?:Mission, preferred?:ReadonlyMap<string,number>) {
  const jobs=m?.jobs??[];
  const states=m?taskStates(m):[];
  const status=m?.stopping?"stopped":m?.status;
  const pending=m?"waiting":"idle";
  const planner:State=status==="planning"||(status==="running"&&m?.replanning)?"working":jobs.length?"done":status==="failed"?"blocked":pending;
  const reviewed=status==="ready"||status==="approved";
  const checks=m?.checks??[];
  const integrated=states.every(state=>state==="done");
  const lastActivity=new Map(m?.events.map((event,i)=>[event.role,i]));
  // Retries retain events but reset checks. Each check logs a QA event
  // before the worker logs the review prompt, even if review later fails.
  const lastCheck=lastActivity.get("QA");
  const interruptedReview=(status==="failed"||status==="stopped")&&
    lastCheck!==undefined&&(lastActivity.get("Reviewer")??-1)>lastCheck;
  const qa:State=status==="verifying"&&integrated?"working":
    !checks.length?(reviewed||status==="reviewing"?"skipped":pending):
    checks.every(c=>c.status==="skipped")?"skipped":
    checks.some(c=>c.status!=="passed")?"blocked":
    status==="reviewing"||reviewed||interruptedReview?"done":pending;
  const checkSummary=checks.map(c=>c.name+" · "+c.status).join(", ");
  // The aggregate verdict includes QA failures even when code review passed.
  const reviewPassed=m?.review?/^VERDICT: PASS\s*$/i.test(m.review.split("\n")[0]):
    m?.verdict==="Checks passed"||m?.verdict==="Review only";
  const reviewer:State=status==="reviewing"&&integrated?"working":
    reviewed?(reviewPassed?"done":"blocked"):pending;

  // Keep both members of a wave visible while one waits for the other's patch.
  const priority={working:0,built:1,failed:2,waiting:3,done:4};
  // Dependencies can make a lower-numbered task finish in a later wave.
  const recent=(id:number)=>lastActivity.get("Builder "+id)??-1;
  const ids=jobs.map((_,i)=>i+1).sort((a,b)=>{
    const left=jobs[a-1],right=jobs[b-1];
    return priority[left.state]-priority[right.state] || (left.state==="done"?recent(b)-recent(a)||b-a:a-b);
  });
  const locations=plannedLocations(jobs);
  // Fill each workshop from its own history. A recent completion in an
  // occupied workshop must not move either builder to the other one.
  const slots=[0,0];
  for(const id of ids) {
    const home=(locations.get(id)??(id%2?1:2))-1;
    if(!slots[home]) slots[home]=id;
    else if(priority[jobs[id-1].state]<=priority.failed) {
      // A retry can pair unfinished jobs from different planned waves.
      const other=slots[home];
      const needsHome=(n:number)=>jobs[n-1].depends.some(d=>locations.get(d)===2-home);
      const move=needsHome(id)&&!needsHome(other)?other:id;
      slots[home]=move===id?other:id;
      slots[1-home]=move;
      locations.set(move,2-home);
    }
    if(slots[0]&&slots[1]) break;
  }
  // Keep the scheduler's two selected jobs, but pin continuing workers to
  // their visual slots. Swap the pair atomically, including empty slots.
  if(preferred) {
    for(const [role,slot] of preferred) {
      const i=slots.findIndex(id=>states[id-1]==="working"&&role==="Builder "+id);
      if(i<0)continue;
      if(slot!==i+1)slots.reverse();
      break;
    }
    slots.forEach((id,i)=>{if(id)locations.set(id,i+1);});
  }
  // A single reused workshop can otherwise leave a duplicate Builder 2
  // placeholder for an off-screen job.
  const builders=slots.map((id,i)=>{
    const job=jobs[id-1];
    const source=job?.depends.find(d=>locations.get(d)===2-i)??job?.depends[0];
    return {
      role:!id&&jobs[i]?"Workshop "+(i+1):"Builder "+(id||i+1), state:states[id-1]??"idle",
      work:job?.title??"No task assigned", from:locations.get(source)??0,
      activity:job?.activity?.kind,
      sourceRole:source?"Builder "+source:undefined,
    };
  });
  // The last worker can be off screen when several jobs shared a workshop.
  const completed=ids.find(id=>jobs[id-1].state==="done");
  const lastWorkshop=completed?locations.get(completed)??1:slots[1]?2:1;
  const lastBuilder=completed?"Builder "+completed:undefined;
  return [
    {role:"Planner",state:planner,work:m?.goal,from:0,sourceRole:undefined},
    ...builders,
    {role:"QA",state:qa,work:checkSummary||(qa==="skipped"?"No verification ran":"Verify combined work"),
      from:lastWorkshop,sourceRole:lastBuilder},
    {role:"Reviewer",state:reviewer,work:m?.review?.split("\n")[0]||m?.verdict||(qa==="skipped"?"Review combined work":"Review combined work and QA results"),
      from:qa==="skipped"?lastWorkshop:3,sourceRole:qa==="skipped"?lastBuilder:"QA"},
  ];
}
