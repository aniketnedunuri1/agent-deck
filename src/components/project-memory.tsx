"use client";

import { useEffect, useLayoutEffect, useState } from "react";
import { NotebookPen } from "lucide-react";
import { Button } from "./ui/button";
import { Textarea } from "./ui/textarea";

type Memory = {notes:string;version:string};
async function request(cwd:string,save?:Memory):Promise<Memory> {
  const res=await fetch("/api/missions/memory",{
    method:"POST",headers:{"x-agent-deck":"1","content-type":"application/json"},
    body:JSON.stringify({cwd,action:save?"save":"read",...save})
  });
  const data=await res.json();
  if(!res.ok || !data.version)throw Error(data.error||"Project memory unavailable.");
  return data;
}

// Mount with a folder key so a late response can't attach another project's notes.
export function ProjectMemory({cwd,lesson,launch=false,setBusy}:{
  cwd:string;lesson?:string;launch?:boolean;setBusy?:(busy:boolean)=>void;
}) {
  const [saved,setSaved]=useState<Memory>();
  const [draft,setDraft]=useState("");
  const [include,setInclude]=useState(true);
  const [saving,setSaving]=useState(false);
  const [message,setMessage]=useState("");
  const [reload,setReload]=useState(0);
  const [expanded,setExpanded]=useState(false);
  const dirty=!!saved&&saved.notes!==draft;
  const suggested=lesson&&!draft.includes(lesson)?lesson:undefined;
  useEffect(()=>{
    let disposed=false;
    const timer=setTimeout(async()=>{
      try {
        const result=await request(cwd);
        if(!disposed){setSaved(result);setDraft(result.notes);setMessage("");}
      } catch(e) {if(!disposed)setMessage((e as Error).message);}
    },250);
    return ()=>{disposed=true;clearTimeout(timer);};
  },[cwd,reload]);
  useLayoutEffect(()=>{
    setBusy?.(saving||dirty||(launch&&!saved&&!message));
  },[saving,dirty,saved,message,setBusy,launch]);

  function change(value:string) {setDraft(value);setMessage("");}
  async function save() {
    if(!saved||saving)return;
    if(!draft.trim()&&!window.confirm("Clear these notes for future missions? Existing mission history keeps its original copy."))return;
    setSaving(true);
    try {
      const result=await request(cwd,{version:saved.version,notes:draft});
      setSaved(result);setDraft(result.notes);
      setMessage(result.notes?"Saved for future missions.":"Project memory cleared.");
    } catch(e) {setMessage((e as Error).message);}
    finally {setSaving(false);}
  }
  return <section className="rounded-lg border p-3 text-xs">
    {launch&&include&&saved?.notes&&<input type="hidden" name="memoryVersion" value={saved.version}/>}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <button className="flex items-center gap-2 font-medium" type="button" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
        <NotebookPen size={15}/>Project memory
        <span className="text-primary">{expanded?"Hide":saved?.notes?"View notes":"Add notes"}</span>
      </button>
      {launch&&saved?.notes&&<label className="flex items-center gap-2">
        <input type="checkbox" checked={include} onChange={e=>setInclude(e.target.checked)}/>Use for this mission
      </label>}
    </div>
    {suggested&&<div className="mt-3 space-y-2">
      <p className="mission-note">Reviewer suggestion</p>
      <p className="break-words">{suggested}</p>
      <Button variant="outline" type="button" size="sm" disabled={!saved||saving} onClick={()=>{
        change([draft.trim(),suggested].filter(Boolean).join("\n"));setExpanded(true);
      }}>Add to draft</Button>
    </div>}
    {expanded&&saved&&<div className="mt-3 space-y-2">
      <p className="mission-note">Saved on this Mac for this repository and its worktrees. Included notes go to the planner, builders and reviewer. Keep secrets out.</p>
      <Textarea aria-label="Project notes" value={draft} onChange={e=>change(e.target.value)} disabled={saving} maxLength={4000}
        placeholder="Architecture decisions, test conventions or pitfalls to remember…" className="min-h-24"/>
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-auto">{draft.length} / 4,000</span>
        {dirty&&<Button type="button" size="sm" variant="ghost" disabled={saving} onClick={()=>change(saved.notes)}>Discard</Button>}
        <Button type="button" size="sm" disabled={!dirty||saving||draft.length>4000} onClick={save}>{draft.trim()?"Save notes":"Clear notes"}</Button>
      </div>
    </div>}
    {dirty&&!expanded&&<p className="mt-2">Save or discard your draft before continuing.</p>}
    {message&&<p role="status" className="mission-note mt-2">{message} <button type="button" className="underline" onClick={()=>{
      if(dirty&&!window.confirm("Discard the draft and reload saved notes?"))return;
      setSaved(undefined);setMessage("");setReload(n=>n+1);
    }}>Reload</button></p>}
  </section>;
}
