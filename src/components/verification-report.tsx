"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, CircleMinus, CircleX } from "lucide-react";
import { reviewModes, type Check, type TeamTask } from "@/lib/teams";

function Screenshot({id, name, api}: {id:string;name:string;api:string}) {
  const [url,setUrl] = useState("");
  useEffect(()=>{
    let disposed=false;
    let blobUrl="";
    fetch(api+(api.includes("?")?"&":"?")+"id="+encodeURIComponent(id)+"&shot="+encodeURIComponent(name), {
      headers:{"x-agent-deck":"1"},
    }).then(async res=>{
      if (!res.ok) throw new Error();
      const blob=await res.blob();
      if (!disposed) {
        blobUrl=URL.createObjectURL(blob);
        setUrl(blobUrl);
      }
    }).catch(()=>{if(!disposed)setUrl("error");});
    return ()=>{disposed=true;if(blobUrl) URL.revokeObjectURL(blobUrl);};
  },[id,name,api]);
  if (!url || url==="error") return <p>{url ? "Screenshot unavailable" : "Loading screenshot…"}</p>;
  return <a href={url} download={name} title="Save screenshot">
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img src={url} alt={name+" browser capture"} className="mt-2 max-h-96 rounded border object-contain"/>
    <span className="text-xs text-primary underline">Save screenshot</span>
  </a>;
}

export function Results({id,checks,api="/api/teams"}: {id:string;checks:Check[];api?:string}) {
  return <div className="divide-y">{checks.map(check=>{
    const Icon = check.status==="passed" ? CheckCircle2 : check.status==="failed" ? CircleX : CircleMinus;
    return <details key={check.name} className="py-2">
      <summary className="flex cursor-pointer items-center gap-2 text-xs">
        <Icon size={15} className={check.status==="passed" ? "text-chart-2" : check.status==="failed" ? "text-destructive" : "text-muted-foreground"}/>
        <span className="font-medium">{check.name}</span>
        {check.screenshot && <span className="text-muted-foreground">Screenshot</span>}
        <span className="ml-auto capitalize">{check.status}</span>
      </summary>
      {check.command && <p className="mt-2 font-mono text-xs">{check.command} · exit {check.exitCode ?? "unknown"} · {((check.ms??0)/1000).toFixed(1)}s</p>}
      {check.detail && <pre className="mt-2 max-h-44 overflow-auto rounded bg-muted p-2 text-xs">{check.detail}</pre>}
      {check.screenshot && <Screenshot api={api} id={id} name={check.screenshot}/>}
    </details>;
  })}</div>;
}

export function VerificationReport({task}:{task:TeamTask}) {
  if (!task.resolvedMode) return null;
  return <section className="rounded-lg border p-3">
    <div className="flex flex-wrap items-center justify-between gap-1">
      <strong>{task.mode==="auto" && "Auto → "}{reviewModes[task.resolvedMode]}</strong>
      <span className={task.verdict==="Changes required"?"font-medium text-destructive":"font-medium"}>
        {task.verdict || (task.status==="verifying" ? "Running checks…" : "")}
      </span>
    </div>
    {task.firstPass && <details className="my-2 rounded bg-muted px-2 py-1 text-xs">
      <summary className="cursor-pointer">First pass · changes required</summary>
      <Results id={task.id} checks={task.firstPass.checks}/>
      <p className="whitespace-pre-wrap">{task.firstPass.review}</p>
    </details>}
    {task.resolvedMode==="code" && <p className="mt-1 text-xs text-muted-foreground">Read-only review. No automatic checks.</p>}
    {task.checks && <Results id={task.id} checks={task.checks}/>}
    {task.checks?.length ? <p className="mt-1 text-xs text-muted-foreground">Expand a check for evidence. A passing command confirms its exit code. Test file changes alone don’t prove coverage.</p> : null}
  </section>;
}
