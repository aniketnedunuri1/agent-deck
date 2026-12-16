import { spawn, execFileSync } from "node:child_process";
import { createInterface } from "node:readline";
import { cpus, homedir } from "node:os";
import { readFileSync, writeFileSync, renameSync } from "node:fs";
import path from "node:path";
import { weights, launchRate } from "./mission-capacity.mjs";

function ticks() {
  let total=0,idle=0;
  for(const {times} of cpus()) {
    idle+=times.idle;
    total+=times.user+times.nice+times.sys+times.idle+times.irq;
  }
  return {total,idle};
}

export async function machineLoad() {
  const start=ticks();
  await new Promise(resolve=>setTimeout(resolve,300));
  const end=ticks();
  const elapsed=end.total-start.total;
  const cpu=elapsed>0?Math.round(100*(1-(end.idle-start.idle)/elapsed)):null;
  let pressure="unknown";
  if(process.platform==="darwin") {
    try {
      const level=execFileSync("/usr/sbin/sysctl",["-n","kern.memorystatus_vm_pressure_level"],
        {timeout:1000,encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim();
      if(level==="1")pressure="normal";
      else if(level==="2"||level==="4")pressure="high";
    } catch { /* Use gradual launches if macOS cannot report pressure. */ }
  }
  return {cpu,pressure,batch:launchRate(cpu,pressure)};
}

export function codexLimits() {
  return new Promise(resolve=>{
    const child=spawn("codex",["app-server"],{cwd:homedir(),stdio:["pipe","pipe","ignore"]});
    const lines=createInterface({input:child.stdout});
    const timer=setTimeout(()=>finish([]),4000);
    let settled=false;
    function finish(value) {
      if(settled)return;
      settled=true;
      clearTimeout(timer);
      lines.close();
      child.stdin.end();
      child.kill();
      resolve(value);
    }
    child.on("error",()=>finish([]));
    child.on("close",()=>finish([]));
    child.stdin.on("error",()=>{});
    const send=request=>child.stdin.write(JSON.stringify(request)+"\n");
    lines.on("line",line=>{
      let msg;
      try {msg=JSON.parse(line);} catch {return;}
      if(msg?.id===1 && msg.result) {
        send({method:"initialized"});
        send({id:2,method:"account/rateLimits/read"});
      } else if(msg?.id===2) {
        const bucket=msg.result?.rateLimitsByLimitId?.codex??msg.result?.rateLimits;
        finish([bucket?.primary,bucket?.secondary].filter(Boolean).map(w=>({
          used:w.usedPercent,reset:w.resetsAt,window:String(w.windowDurationMins)
        })));
      }
    });
    send({id:1,method:"initialize",params:{clientInfo:{name:"agent_deck",version:"0.1.0"}}});
  });
}

function read(file,fallback) {
  try {return JSON.parse(readFileSync(file,"utf8"));} catch {return fallback;}
}
function store(file,data) {
  try {
    const temp=file+"."+process.pid;
    writeFileSync(temp,JSON.stringify(data),{mode:0o600});
    renameSync(temp,file);
  } catch { /* A missing cache must not break an existing mission. */ }
}

export function quotaTracker(root) {
  const history=path.join(root,"usage-samples.json");
  const cache=path.join(root,"claude-limits.json");
  function claudeEvent(info) {
    if(!info || !["five_hour","seven_day"].includes(info.rateLimitType))return;
    const used=info.status==="rejected"?100:typeof info.utilization==="number"?info.utilization*100:NaN;
    if(!Number.isFinite(used)||!Number.isFinite(info.resetsAt))return;
    const readings=read(cache,{});
    readings[info.rateLimitType]={used,reset:info.resetsAt,window:info.rateLimitType,time:Date.now()};
    store(cache,readings);
  }
  async function snapshot(agents,previous,finished=[]) {
    const providers={};
    const samples=read(history,[]);
    const [load,codex]=await Promise.all([machineLoad(),agents.includes("codex")?codexLimits():[]]);
    const now=Date.now();
    for(const agent of new Set(agents)) {
      const windows=agent==="codex"?codex:Object.values(read(cache,{})).filter(w=>now-w.time<15*60_000);
      const tightest=windows.filter(w=>Number.isFinite(w.used)&&w.used>=0&&w.used<=100&&
        (!w.reset||w.reset*1000>now)).sort((a,b)=>b.used-a.used)[0];
      if(!tightest)continue;
      const {used,window,reset}=tightest;
      const left=100-used;
      const prior=previous?.providers[agent];
      const batch=finished.filter(j=>j.assignment.agent===agent);
      // Only learn from comparable readings for one model in the same reset period.
      if(batch.length && reset && prior?.reset===reset && prior.window===window &&
        prior.left>left && batch.every(j=>j.assignment.model===batch[0].assignment.model)) {
        const units=batch.reduce((n,j)=>n+(weights[j.size]??1),0);
        samples.push({agent,window,model:batch[0].assignment.model,cost:Number(((prior.left-left)/units).toFixed(4))});
        store(history,samples.slice(-200));
      }
      const matching=samples.filter(s=>s.agent===agent&&s.window===window);
      const rates=[...new Set(matching.map(s=>s.model))].map(model=>{
        const values=matching.filter(s=>s.model===model).slice(-12).map(s=>s.cost).sort((a,b)=>a-b);
        return {model,cost:values.length<3?5:Math.max(1,values[Math.floor(values.length*.75)]),samples:values.length};
      });
      providers[agent]={left,window,reset,rates};
    }
    return {...load,providers,time:now};
  }
  return {snapshot,claudeEvent};
}
