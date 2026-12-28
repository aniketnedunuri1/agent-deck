import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { changeTask, projectFor, taskForSend } from "./resident-tasks.mjs";
import { checkCapacity, link } from "./resident-delegation.mjs";
import { routePrompt } from "./resident-routing.mjs";
import { restricted } from "./resident-permissions.mjs";

// Each linked turn reserves one run. Claim spends it by setting dispatchOrder.
export function installPlans(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS lead_plans(
      parent TEXT PRIMARY KEY REFERENCES tasks(id), source TEXT UNIQUE NOT NULL REFERENCES turns(id),
      request TEXT UNIQUE NOT NULL, proposal TEXT NOT NULL, state TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 0, events TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS plan_steps(
      turnId TEXT PRIMARY KEY REFERENCES delegations(turnId), parent TEXT NOT NULL REFERENCES lead_plans(parent),
      position INTEGER NOT NULL, UNIQUE(parent,position)
    );
    CREATE TABLE IF NOT EXISTS plan_dependencies(
      step TEXT REFERENCES plan_steps(turnId), prerequisite TEXT REFERENCES plan_steps(turnId),
      PRIMARY KEY(step,prerequisite)
    );
    CREATE INDEX IF NOT EXISTS planDependents ON plan_dependencies(prerequisite);
    CREATE TRIGGER IF NOT EXISTS stop_plan_dependents AFTER UPDATE OF status ON turns
      WHEN NEW.status IN ('failed','stopped') AND OLD.status<>NEW.status
      BEGIN
        UPDATE turns SET status='stopped',cancelled=1,activity='Prerequisite did not complete'
        WHERE id IN (SELECT step FROM plan_dependencies WHERE prerequisite=NEW.id) AND status='queued';
      END;
  `);
}

function valid(value,max) {
  return typeof value==="string" && value.trim() && !value.includes("\0") && value.length<=max;
}

// Earlier indices guarantee a DAG. Never accept model-selected routes or permissions.
export function proposal(turn) {
  if (turn?.source!=="user" || turn.local || turn.status!=="completed" || turn.agent!==turn.thread) return;
  if (turn.answer.match(/^```lead-plan\b/gm)?.length!==1) return;
  const block=turn.answer.match(/^```lead-plan[ \t]*\r?\n([\s\S]*?)^```[ \t]*\r?$/m)?.[1];
  if (!block || block.includes("```")) return;
  let raw;
  try { raw=JSON.parse(block); } catch { return; }
  const {goal,budget,steps}=raw ?? {};
  if (!valid(goal,1000) || !Array.isArray(steps) || budget!==steps.length || budget<1 || budget>3) return;
  const names=new Set();
  for (const step of steps) {
    const {helper,brief,after}=step ?? {};
    if (!valid(helper,64) || !valid(brief,4000) || !Array.isArray(after) || after.length>names.size ||
        new Set(after).size!==after.length || after.some(n=>!Number.isInteger(n) || n<1 || n>names.size)) return;
    names.add(helper.trim().toLowerCase());
  }
  if (names.size!==budget) return;
  return {goal:goal.trim(),budget,steps:steps.map(({helper,brief,after})=>({helper:helper.trim(),brief:brief.trim(),after}))};
}

function resolve(db,thread,project,draft) {
  const agents=db.prepare(`SELECT id,profile FROM agents WHERE id<>? AND
    (json_extract(profile,'$.folder')=? OR id IN (SELECT agent FROM resident_projects WHERE folder=?))`)
    .all(thread,project,project).map(row=>({id:row.id,...JSON.parse(row.profile)}));
  return {...draft,steps:draft.steps.map(step=>{
    const matches=agents.filter(a=>a.name.toLowerCase()===step.helper.toLowerCase());
    if (matches.length!==1) return step;
    const {id,name,provider,model,instructions}=matches[0];
    return {...step,route:{id,name,provider,model,instructions}};
  })};
}

export function planFor(db,parent) {
  const row=db.prepare("SELECT * FROM lead_plans WHERE parent=?").get(parent);
  if (!row) return;
  const approved=JSON.parse(row.proposal);
  const results=db.prepare(`SELECT s.turnId,t.taskId,t.status,t.activity,t.error,t.dispatchOrder IS NOT NULL AS spent,
    CASE WHEN t.status='completed' THEN substr(t.answer,1,500) END AS excerpt,
    (json_extract(a.profile,'$.folder')=k.project OR EXISTS
      (SELECT 1 FROM resident_projects WHERE agent=t.agent AND folder=k.project)) AS available
    FROM plan_steps s JOIN turns t ON t.id=s.turnId JOIN tasks k ON k.id=t.taskId JOIN agents a ON a.id=t.agent
    WHERE s.parent=? ORDER BY s.position`).all(parent);
  const steps=approved.steps.map((step,i)=>{
    // Instructions remain pinned for launch. History only needs the runtime.
    delete step.route.instructions;
    const result=results[i];
    if (!result.available) return {...step,turnId:result.turnId,status:result.status,available:false};
    return {...step,...result,available:true};
  });
  const active=results.some(r=>["queued","running"].includes(r.status));
  const state=!active && ["active","paused"].includes(row.state)
    ? results.every(r=>r.status==="completed") ? "completed" : "incomplete" : row.state;
  return {...approved,steps,source:row.source,revision:row.revision,state,events:JSON.parse(row.events),
    remaining:approved.budget-results.reduce((sum,r)=>sum+r.spent,0)};
}

export function attachPlans(db,tasks,turns,delegations,thread,project) {
  const byId=new Map(turns.map(t=>[t.id,t]));
  const children=new Set(delegations.map(d=>d.childTaskId));
  const parents=new Set(delegations.filter(d=>d.planSource).map(d=>d.parentTaskId));
  for (const task of tasks) {
    if (children.has(task.id)) continue;
    if (parents.has(task.id)) task.plan=planFor(db,task.id);
    else {
      const draft=proposal(byId.get(task.latestTurnId));
      if (draft) task.proposal=resolve(db,thread,project,draft);
    }
  }
}

export function planStep(db,id) {
  const row=db.prepare(`SELECT s.position,p.proposal,k.project,k.thread FROM plan_steps s
    JOIN lead_plans p ON p.parent=s.parent JOIN tasks k ON k.id=s.parent WHERE s.turnId=?`).get(id);
  if (!row) return;
  projectFor(db,row.thread,row.project);
  return {...JSON.parse(row.proposal).steps[row.position],project:row.project};
}

export function coordinate(db,body,now,{enqueue,field,check}) {
  const thread=field(body.thread,"agent",64,true);
  const project=field(body.project,"project",4096,true);
  const parent=taskForSend(db,thread,field(body.taskId,"task",64,true),project);
  const {source,request,decision}=body;
  const plan=planFor(db,parent);
  if (decision==="approve") {
    check(typeof request==="string" && /^[\w-]{8,100}$/.test(request),"Invalid plan request.");
    if (plan) {
      const prior=db.prepare("SELECT request,proposal FROM lead_plans WHERE parent=?").get(parent);
      check(prior.request===request && source===plan.source && isDeepStrictEqual(JSON.parse(prior.proposal),body.plan),
        "This task already has a plan.");
      return thread;
    }
    check(!db.prepare("SELECT 1 FROM delegations WHERE childTaskId=?").get(parent),"Helpers cannot delegate.");
    const latest=db.prepare(`SELECT * FROM turns WHERE taskId=? AND status='completed' AND local=0
      ORDER BY coalesce(dispatchOrder,rowid) DESC LIMIT 1`).get(parent);
    const draft=proposal(latest);
    check(draft && source===latest.id && !db.prepare("SELECT 1 FROM turns WHERE taskId=? AND status IN ('running','queued')").get(parent),
      "Review the latest completed proposal.");
    const approved=resolve(db,thread,project,draft);
    for (const [i,step] of approved.steps.entries()) {
      check(step.route,"Choose a unique specialist in this project.");
      step.brief=field(body.plan?.steps?.[i]?.brief,"brief",4000,true);
      const route=routePrompt({...step.route,permissions:restricted},step.brief);
      check(!route.local && !route.blocked,route.blocked || "Use task status directly.");
      step.effort=route.effort;
    }
    check(isDeepStrictEqual(approved,body.plan),"The proposal or runtime changed. Review again.");
    checkCapacity(db,parent,approved.steps.map(s=>s.route.id));
    db.prepare("INSERT INTO lead_plans(parent,source,request,proposal,state,events) VALUES(?,?,?,?,'active',?)")
      .run(parent,source,request,JSON.stringify(approved),JSON.stringify([{decision,at:now}]));
    const ancestors=[];
    for (const [i,{route,brief,after}] of approved.steps.entries()) {
      const child=changeTask(db,{action:"newTask",thread:route.id,project,title:"Plan · "+(i+1)+" · "+randomUUID().slice(0,8)},field);
      const key="delegate:plan:"+request+":"+i;
      enqueue(db,route.id,[route.id],brief,"user",now,key,child,{project,expectedRoutes:[route],reasoning:"auto"});
      link(db,parent,child,key);
      const {turnId}=db.prepare("SELECT turnId FROM delegations WHERE childTaskId=?").get(child);
      db.prepare("INSERT INTO plan_steps VALUES(?,?,?)").run(turnId,parent,i);
      // Transitive edges stop descendants even with recursive triggers off.
      const deps=new Set(after.flatMap(n=>ancestors[n-1]));
      for (const dep of deps) db.prepare("INSERT INTO plan_dependencies VALUES(?,?)").run(turnId,dep);
      ancestors.push([...deps,turnId]);
    }
    return thread;
  }
  check(plan && plan.source===source && plan.revision===body.revision,"Plan changed. Review again.");
  let state;
  if (decision==="save" && ["completed","incomplete"].includes(plan.state)) {
    const replies=plan.steps.filter(s=>s.status==="completed");
    check(replies.length && replies.every(s=>s.available),"Review available replies first.");
    const summary=field(body.summary,"summary",2000,true);
    const sources=replies.map(s=>s.route.name+" · "+s.turnId).join("\n");
    const task=db.prepare("SELECT * FROM tasks WHERE id=?").get(parent);
    check(task.revision===body.checkpointRevision,"Checkpoint changed. Review again.");
    const evidence=[task.evidence,summary,sources].filter(Boolean).join("\n");
    check(evidence.length<=2000,"Shorten the summary or make room in checkpoint evidence.");
    changeTask(db,{...task,action:"checkpoint",project,evidence},field);
    state="saved";
  } else {
    check(["active","paused"].includes(plan.state),"Plan already settled.");
    if (decision==="pause" && plan.state==="active") state="paused";
    else if (decision==="resume" && plan.state==="paused") state="active";
    else if (decision==="cancel") {
      state="cancelled";
      db.prepare(`UPDATE turns SET cancelled=1,activity='Plan cancelled',
        status=CASE WHEN status='queued' THEN 'stopped' ELSE status END
        WHERE id IN (SELECT turnId FROM plan_steps WHERE parent=?) AND status IN ('queued','running')`).run(parent);
    } else throw Error("Invalid plan decision.");
  }
  db.prepare("UPDATE lead_plans SET state=?,revision=revision+1,events=? WHERE parent=?")
    .run(state,JSON.stringify([...plan.events,{decision,at:now}]),parent);
  return thread;
}
