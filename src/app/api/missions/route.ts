import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { projectKey, readMemory } from "@/lib/server/project-memory";
import { validAssignment,validCrew } from "@/lib/mission-agents";
import { deliver } from "@/lib/server/mission-delivery";
import { guard } from "@/lib/server/guard";
import { activeMission, followUpLimit, prepareMissionTrace, type Mission } from "@/lib/missions";
import { originalCount } from "@/lib/mission-summary";
import { teamAgents, reviewModes } from "@/lib/teams";
import { boardMessages, publish } from "../../../../scripts/mission-board.mjs";
import { missionVerdict, resolveMissionMode } from "../../../../scripts/qa-plan.mjs";

const root=path.join(os.homedir(),"Library","Application Support","Agent Deck","missions-v1");
const valid=(id:string)=>typeof id==="string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id);
const reply=(value:object,status=200)=>Response.json(value,{status,headers:{"Cache-Control":"no-store"}});
const fail=(error:string,status=400)=>reply({error},status);
const exists=(file:string)=>fs.stat(file).then(()=>true,()=>false);
async function read(id:string) {
  if(!valid(id)) return;
  const dir=path.join(root,id), file=path.join(dir,"state.json");
  const data=await fs.readFile(file,"utf8").catch(()=>null);
  if(!data) return;
  const m:Mission=JSON.parse(data);
  if(activeMission(m)) {
    if(Date.now()-(await fs.stat(file)).mtimeMs>120000) {
      for(const job of m.jobs) delete job.activity;
      m.status="failed";
      m.error="Worker stopped reporting. Check worktrees before retrying.";
    } else {
      m.pausing=await exists(path.join(dir,"pause"));
      m.stopping=await exists(path.join(dir,"stop"));
    }
  }
  return m;
}
function gitHead(m:Mission) {
  return promisify(execFile)("git",["-C",m.cwd,"rev-parse","refs/heads/"+m.branch]).then(r=>r.stdout.trim(),()=>"");
}

export async function GET(req:Request) {
  const denied=guard(req,{write:true});
  if(denied) return denied;
  const params=new URL(req.url).searchParams;
  const id=params.get("id");
  if(id) {
    const m=await read(id);
    if(!m) return fail("Mission not found",404);
    if(params.has("diff")) {
      if(!["ready","approved"].includes(m.status)) return fail("Wait for the mission result.");
      try {
        const {stdout}=await promisify(execFile)("git",["-C",m.cwd,"diff","--no-ext-diff","--no-textconv",m.base,m.head||m.branch,"--"],{timeout:10000,maxBuffer:8000000});
        return reply({patch:stdout.slice(0,300000)+(stdout.length>300000?"\n… truncated. Inspect the branch locally for the complete patch.":"")});
      } catch {return fail("Unable to load the diff. Inspect the branch locally.");}
    }
    const shot=params.get("shot");
    if(shot) {
      const retry=params.get("retry");
      if(retry&&(!valid(retry)||retry!==m.recheck?.id))return fail("Unknown browser run",404);
      const checks=retry?m.recheck?.checks:m.checks;
      if(!/^(desktop|mobile)\.png$/.test(shot)||!checks?.some(c=>c.screenshot===shot)) return fail("Unknown capture",404);
      const data=await fs.readFile(path.join(root,id,retry||"",shot)).catch(()=>null);
      return data ? new Response(data,{headers:{"Content-Type":"image/png","Cache-Control":"no-store"}}) : fail("Missing capture",404);
    }
    const messages=boardMessages(path.join(root,id));
    for(const post of messages) {
      if(post.author!=="Planner" || post.kind!=="update" || post.text.length!==600)continue;
      const tasks=m.jobs.map((job,i)=>(i+1)+". "+job.title);
      const count=originalCount(m);
      if(tasks.join(" · ").startsWith(post.text))post.text=tasks.slice(0,count).join("\n\n");
    }
    if(activeMission(m)) {
      m.heartbeat=(await fs.stat(path.join(root,id,"state.json"))).mtimeMs;
      const edits:Record<number,string[]>={};
      await Promise.all(m.jobs.map(async(job,i)=>{
        if(m.status!=="running"||job.state!=="working"||!job.path)return;
        try {
          const {stdout}=await promisify(execFile)("git",["--no-optional-locks","-C",job.path,"status","--porcelain","-z","--no-renames","--untracked-files=normal"],{timeout:1500,maxBuffer:256000});
          edits[i]=stdout.split("\0").filter(Boolean).map(line=>line.slice(3)).filter(name=>!name.startsWith(".deck-"));
        } catch { /* A completed builder may have removed its worktree. */ }
      }));
      m.edits=edits;
    }
    if(m.npmLock===undefined&&m.status==="ready")m.npmLock=await exists(path.join(m.workspace,"package-lock.json"));
    return reply({mission:m,messages});
  }
  const list=[];
  for(const id of await fs.readdir(root).catch(()=>[])) {
    const m=await read(id);
    if(m) {
      const messages=["approved","stopped"].includes(m.status)?[]:boardMessages(path.join(root,id));
      const answered=new Set(messages.map(p=>p.replyTo));
      const questions=messages.filter(p=>p.kind==="question" && p.author!=="You" && !answered.has(p.id)).map(p=>p.id);
      list.push({id,goal:m.goal.slice(0,140),status:m.status,updated:m.updated,branch:m.branch,questions,verdict:m.verdict,completed:m.jobs.filter(j=>j.state==="done").length,total:m.jobs.length});
    }
  }
  return reply({missions:list.sort((a,b)=>b.updated-a.updated)});
}

async function write(m:Mission) {
  const file=path.join(root,m.id,"state.json");
  await fs.writeFile(file+".next",JSON.stringify(m),{mode:0o600});
  await fs.rename(file+".next",file);
}
export async function POST(req:Request) {
  const denied=guard(req,{write:true});
  if(denied) return denied;
  const b=await req.json().catch(()=>null);
  if(!b || typeof b.action!=="string") return fail("Missing action");
  const start=b.action==="start";
  const id=start?randomUUID():b.id;
  if(!valid(id)) return fail("Invalid mission");
  const dir=path.join(root,id);
  if(start) await fs.mkdir(dir,{mode:0o700,recursive:true});
  const lock=path.join(dir,"updating");
  if(!await fs.mkdir(lock).then(()=>true,()=>false)) return fail("Mission unavailable or updating",409);
  try {
    let m:Mission;
    if(start) {
      if(typeof b.cwd!=="string" || typeof b.goal!=="string" || !b.goal.trim() || b.goal.length>8000 ||
         !teamAgents.includes(b.builder)||!teamAgents.includes(b.reviewer)||typeof b.mode!=="string"||!Object.hasOwn(reviewModes,b.mode))
        return fail("Choose a repository, objective, agents and verification.");
      if(b.crew!==undefined && (!validCrew(b.crew)||b.builder!==b.crew.builder.agent||b.reviewer!==b.crew.reviewer.agent))
        return fail("Check the provider and model for each role.");
      const folder=b.cwd.trim().replace(/^~(?=$|\/)/,os.homedir());
      if(!path.isAbsolute(folder)) return fail("Enter an absolute repository path.");
      const git=async (...args:string[])=>(await promisify(execFile)("git",["-C",folder,...args],{timeout:5000})).stdout.trim();
      const cwd=await git("rev-parse","--show-toplevel").catch(()=>"");
      const base=await git("rev-parse","--verify","HEAD^{commit}").catch(()=>"");
      if(!cwd||!base) return fail("Choose a local Git repository with at least one commit.");
      let memory;
      if(b.memoryVersion) {
        const saved=await readMemory(await projectKey(cwd));
        if(saved.version!==b.memoryVersion) return fail("Project memory changed. Reload the notes before starting.",409);
        memory=saved.notes;
      }
      const resolvedMode=resolveMissionMode(b.mode,b.goal);
      m={id,cwd,base,memory,crew:b.crew,goal:b.goal.trim(),builder:b.builder,reviewer:b.reviewer,created:Date.now(),updated:Date.now(),
        resolvedMode,preflight:resolvedMode!=="code",installBuilders:b.installBuilders===true&&b.install===true&&resolvedMode!=="code",install:b.install===true && resolvedMode!=="code",branch:"mission/"+id.slice(0,12),
        workspace:path.join(await fs.realpath(dir),"combined"),jobs:[],events:[],status:"planning"};
    } else {
      const current=await read(id);
      if(!current) return fail("Mission not found",404);
      m=current;
      if(b.action==="delivery") {
        try {
          const delivery=await deliver(m,b);
          if(b.step!=="status"){
            m.updated=Date.now();
            m.events.push({role:"You",time:m.updated,text:"GitHub · "+b.step+" · "+delivery.repo+" · "+m.head?.slice(0,8)+(delivery.pull?" · #"+delivery.pull.number:"")});
            await write(m);
          }
          return reply({delivery});
        } catch(error){return fail((error as Error).message,409);}
      }
      if(b.action==="post") {
        if(m.status==="approved")return fail("This mission has been approved.",409);
        if(b.kind==="update")return fail("Invalid message type.");
        const message=publish(dir,"You",b.kind,b.text,b.replyTo);
        if(!message)return fail("Use a valid message type, up to 600 characters and an existing question for replies.");
        return reply({message,messages:boardMessages(dir)});
      }
      if(activeMission(m)) {
        if(!["pause","stop"].includes(b.action) || (b.action==="pause" && !["running","verifying"].includes(m.status))) return fail("Mission is busy",409);
        await fs.writeFile(path.join(dir,b.action),"");
        return reply({mission:await read(id)});
      }
      const project=b.action==="retryChecks";
      if((project&&m.status==="ready")||(b.action==="recheck"&&["ready","approved"].includes(m.status))) {
        if(project) {
          if(!["testing","full"].includes(m.resolvedMode??"")||!m.review)return fail("No project checks to retry.");
          if(b.head!==m.head)return fail("Reload the latest review before retrying.",409);
        } else if(!["browser","full"].includes(m.resolvedMode||"")||!Number.isInteger(b.job)||!m.jobs[b.job]?.report)
          return fail("Select a builder with a browser flow.");
        if(!m.head||await gitHead(m)!==m.head)return fail("The branch changed since review.",409);
        const run=randomUUID();
        const output=path.join(dir,run);
        if(!project)await fs.mkdir(output,{mode:0o700});
        const worker=path.join(process.cwd(),"scripts","browser-recheck.mjs");
        const {stdout}=await promisify(execFile)("/bin/zsh",["-lic",'exec node "$1" "$2" "$3" "$4"',"agent-deck",worker,dir,output,project?(b.install===true?"install":"project"):String(b.job)]);
        const result=JSON.parse(stdout.trim().split("\n").at(-1)||"{}");
        if(result.error||!result.checks?.length)return fail(result.error||"No check results returned.",409);
        if(await gitHead(m)!==m.head)return fail("The branch changed during checks.",409);
        m.updated=Date.now();
        const summary=result.checks.map((c:{name:string;status:string})=>c.name+" "+c.status).join(", ");
        if(project) {
          m.events.push({role:"QA",time:m.updated,head:m.head,runId:run,checks:m.checks,text:"Project checks retried · "+summary});
          const browser=m.checks?.filter(c=>["Browser","Desktop","Mobile","Interaction"].includes(c.name))??[];
          m.checks=[...result.checks,...browser];
          m.verdict=missionVerdict(m.review,m.checks,m.resolvedMode);
        } else {
          m.recheck={id:run,time:m.updated,job:b.job,checks:result.checks};
          m.events.push({role:"QA",time:m.updated,text:"Browser recheck · Builder "+(b.job+1)+" · "+summary});
        }
        await write(m);
        return reply({mission:m});
      }
      if((b.action==="approve"&&m.status==="ready")||(b.action==="reopen"&&m.status==="approved")) {
        if(!m.head||await gitHead(m)!==m.head)return fail("The branch changed since review. Inspect it before continuing.",409);
        m.status=b.action==="approve"?"approved":"ready";
        m.updated=Date.now();
        m.events.push({role:"You",time:m.updated,text:(m.status==="approved"?"Approved locally":"Reopened for review")+" · "+m.head.slice(0,8)});
        await write(m);
        return reply({mission:m});
      }
      if(b.action!=="resume" || !["paused","planned","failed","stopped","ready"].includes(m.status)) return fail("Cannot resume this mission.");
      if(m.status==="planned" && b.dynamic===true) m.followUpLimit=followUpLimit;
      if(b.assignments!==undefined) {
        if(m.status!=="planned"||!Array.isArray(b.assignments)||b.assignments.length!==m.jobs.length||
          !b.assignments.every(validAssignment)||!validAssignment(b.reviewAssignment))
          return fail("Choose a valid agent and model for each task and the review.");
        m.jobs.forEach((job,i)=>{job.assignment=b.assignments[i];});
        m.crew={
          planner:m.crew?.planner??{agent:m.reviewer,model:""},
          builder:m.crew?.builder??{agent:m.builder,model:""},
          reviewer:b.reviewAssignment
        };
        m.reviewer=b.reviewAssignment.agent;
      }
      const guidance=typeof b.guidance==="string"?b.guidance.trim():"";
      if(guidance.length>64000)return fail("Guidance exceeds 64,000 characters. Shorten it before continuing.");
      if(m.status==="ready") {
        if(!guidance) return fail("Describe the changes to request.");
        delete m.followUpLimit; // A requested revision authorizes one specific task.
        m.plannedCount??=originalCount(m);
        m.jobs.push({revision:b.revision==="scope"?"scope":"repair",title:guidance,depends:m.jobs.map((_,i)=>i+1),state:"waiting"});
      }
      if(guidance) {
        Object.assign(m,{guidance});
        m.events.push({role:"You",time:Date.now(),text:guidance});
      }
      for(const marker of ["stop","pause"]) await fs.rm(path.join(dir,marker),{force:true});
      // Convert archived browser missions only when the next run starts.
      m.resolvedMode=resolveMissionMode(m.resolvedMode,m.goal);
      if(m.resolvedMode==="code")m.install=false;
      delete m.recheck;delete m.checks;
      delete m.pausing;delete m.stopping;delete m.error;delete m.review;delete m.lesson;delete m.verdict;
      m.status=m.jobs.length?"running":"planning";
      m.stageStarted=Date.now();
      m.updated=Date.now();
    }
    const worker=path.join(process.cwd(),"scripts","mission-worker.mjs");
    if(!await exists(worker)) return fail("Missing mission worker",500);
    for(const job of m.jobs) delete job.activity;
    prepareMissionTrace(m);
    m.runId=randomUUID();
    await write(m);
    const child=spawn("/bin/zsh",["-lic",'exec node "$1" "$2"',"agent-deck",worker,dir],{detached:true,stdio:"ignore"});
    const failed=async()=>{
      const latest=await read(id);
      if(latest && latest.runId===m.runId && activeMission(latest)) {
        if(latest.stopping) latest.status="stopped";
        else {
          latest.status="failed";
          latest.error="Mission worker exited unexpectedly. Check Node and your CLI installation.";
        }
        for(const job of latest.jobs) delete job.activity;
        await write(latest);
      }
    };
    child.once("error",()=>void failed().catch(console.error));
    child.once("exit",code=>{if(code!==0)void failed().catch(console.error);});
    child.unref();
    return reply({mission:m});
  } finally {await fs.rmdir(lock);}
}
