"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { assignmentLabel, validCrew, validAssignment, type Assignment, type Crew } from "@/lib/mission-agents";
import { teamAgents, type TeamAgent } from "@/lib/teams";
import { agentInfo, type AgentId } from "@/lib/types";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";

export async function defaults(crew?:Crew):Promise<Crew|null> {
  const res=await fetch("/api/missions/defaults",{
    headers:{"x-agent-deck":"1","content-type":"application/json"},
    ...(crew?{method:"POST",body:JSON.stringify(crew)}:{})
  });
  const data=await res.json();
  if(!res.ok)throw Error(data.error||"Unable to read mission defaults.");
  return validCrew(data.crew)?data.crew:null;
}

export function useCrewDefaults() {
  const [saved,setSaved]=useState<Crew|null>();
  useEffect(()=>{
    let disposed=false;
    defaults().then(value=>{if(!disposed)setSaved(value);}).catch(()=>{
      if(!disposed){toast.error("Couldn't load mission defaults. Check the selected agents.");setSaved(null);}
    });
    return ()=>{disposed=true;};
  },[]);
  return saved;
}

const roles={planner:"Planner",builder:"Builders",reviewer:"Reviewer"};
export function AgentSettings({installed,rows,change,action,label,requireValid=false}:{
  installed:AgentId[];rows:{name:string;value:Assignment}[];
  change:(index:number,a:Assignment)=>void;action:()=>void;label:string;requireValid?:boolean;
}) {
  const names=[...new Set(rows.map(r=>assignmentLabel(r.value)))];
  const valid=rows.every(r=>validAssignment(r.value)&&installed.includes(r.value.agent));
  return <details className="min-w-0 rounded-lg border px-3 py-1">
    <summary className="text-xs font-medium">Agents &amp; models
      <span className="mission-note ml-2">{names.length===1?names[0]:"Custom assignments"}</span>
    </summary>
    <div className="grid gap-2 border-t py-3">
      {rows.map(({name,value},i)=><div key={name} className="grid min-w-0 items-center gap-2 sm:grid-cols-[6rem_9rem_1fr]">
        <span className="text-xs font-medium">{name}</span>
        <Select value={value.agent} onValueChange={v=>change(i,{agent:v as TeamAgent,model:""})}>
          <SelectTrigger aria-label={name+" provider"} className="w-full"><SelectValue/></SelectTrigger>
          <SelectContent className="task-options" position="popper">
            {teamAgents.map(a=><SelectItem key={a} disabled={!installed.includes(a)} value={a}>{agentInfo(a).label}</SelectItem>)}
          </SelectContent>
        </Select>
        <Input aria-label={name+" model"} aria-invalid={!validAssignment(value)} value={value.model}
          onChange={e=>change(i,{...value,model:e.target.value.trim()})}
          placeholder="CLI default" className="font-mono md:text-xs" maxLength={100} spellCheck={false}/>
      </div>)}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="mission-note">Enter a model ID or leave blank to use the CLI default.</p>
        <Button type="button" size="sm" variant="outline" disabled={!valid&&requireValid} onClick={action}>{label}</Button>
      </div>
      {!valid&&<p role="alert">Choose installed providers and valid model IDs without spaces.</p>}
    </div>
  </details>;
}

export function CrewSettings({crew,installed,change}:{crew:Crew;installed:AgentId[];change:(crew:Crew)=>void}) {
  const keys=Object.keys(roles) as (keyof Crew)[];
  return <AgentSettings installed={installed} rows={keys.map(key=>({name:roles[key],value:crew[key]}))}
    change={(i,a)=>change({...crew,[keys[i]]:a})} label="Save defaults" requireValid
    action={async()=>{
      try {await defaults(crew);toast.success("Saved defaults for new missions on this Mac.");}
      catch(e){toast.error((e as Error).message);}
    }}/>;
}
