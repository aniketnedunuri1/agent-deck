"use client";

import { useEffect, useState } from "react";
import { ExternalLink, GitPullRequest } from "lucide-react";
import type { Mission } from "@/lib/missions";
import type { Delivery } from "@/lib/server/mission-delivery";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";

type Step="status"|"push"|"create"|"merge";
async function request(id:string,head:string,step:Step,extra:object={}) {
  const res=await fetch("/api/missions",{method:"POST",headers:{"x-agent-deck":"1","content-type":"application/json"},
    body:JSON.stringify({action:"delivery",id,head,step,...extra})});
  const data=await res.json();
  if(!res.ok)throw Error(data.error||"Unable to check GitHub.");
  return data.delivery as Delivery;
}

export function MissionDelivery({mission:m}:{mission:Mission}) {
  const [info,setInfo]=useState<Delivery>();
  const [busy,setBusy]=useState(true);
  const [error,setError]=useState("");
  const [confirm,setConfirm]=useState(false);
  const [title,setTitle]=useState("");
  const [body,setBody]=useState("Approved mission commit "+m.head?.slice(0,8)+"\n\nReview result · "+(m.verdict||"Unavailable"));
  const {id,head=""}=m;
  useEffect(()=>{
    let disposed=false;
    request(id,head,"status").then(data=>{if(!disposed)setInfo(data);})
      .catch(e=>{if(!disposed)setError(e.message);})
      .finally(()=>{if(!disposed)setBusy(false);});
    return ()=>{disposed=true;};
  },[id,head]);
  async function run(step:Step) {
    setBusy(true);setError("");setConfirm(false);
    try {
      setInfo(await request(id,head,step,{repo:info?.repo,base:info?.base,number:info?.pull?.number,
        ...(step==="create"?{title,body}:{})}));
    } catch(e){setError((e as Error).message);}
    finally{setBusy(false);}
  }
  const pr=info?.pull;
  const merged=pr?.state==="merged";
  const action=pr?"merge":info?.pushed?"create":"push";
  const label={merge:"Merge PR #"+pr?.number,create:"Create pull request",push:"Push branch"}[action];
  return <div className="space-y-4">
    <div className="flex items-center justify-between gap-2">
      <h3 className="flex items-center gap-2"><GitPullRequest size={18}/>{merged?"Merged":pr?"Pull request open":info?.pushed?"Branch pushed":"GitHub delivery"}</h3>
      <Button variant="outline" size="sm" disabled={busy} onClick={()=>run("status")}>{busy?"Working…":"Refresh"}</Button>
    </div>
    {error&&<p role="alert" className="desk-warning">{error}</p>}
    {info&&<>
      <div className="rounded-lg border p-3 space-y-1">
        <strong>{info.repo}</strong>
        <p className="font-mono text-xs">{pr?.branch??m.branch} → {pr?.base??info.base}</p>
        <p className="mission-note">Approved commit {head.slice(0,8)} · {m.verdict}</p>
      </div>
      {pr&&<a className="inline-flex items-center gap-2 text-primary underline" href={pr.url} target="_blank" rel="noreferrer">View PR #{pr.number} on GitHub <ExternalLink size={14}/></a>}
      {merged?<p>Merged on GitHub. Local checkouts and installed apps remain unchanged.</p>:
        pr&&!pr.exact?<p>This PR has a different branch, commit, base or draft status. Review it on GitHub before merging.</p>:
        info.conflict?<p>The remote branch has changed. Compare the commits on GitHub before continuing.</p>:<>
          {action==="create"&&<div className="space-y-2">
            <Input aria-label="Pull request title" placeholder="Pull request title" value={title} maxLength={150} onChange={e=>setTitle(e.target.value)}/>
            <Textarea aria-label="Pull request description" value={body} maxLength={6000} onChange={e=>setBody(e.target.value)}/>
          </div>}
          {action==="push"&&<p>Publish the approved commit and its history to {info.repo}. Your uncommitted edits stay local.</p>}
          {action==="merge"&&<p>Merge {head.slice(0,8)} into {info.base} on GitHub. This updates the shared branch.</p>}
          <div className="flex justify-end gap-2">
            {confirm&&<Button variant="ghost" onClick={()=>setConfirm(false)}>Cancel</Button>}
            <Button className="mission-gold" disabled={busy||!!error||(action==="create"&&!title.trim())}
              onClick={()=>action==="create"||confirm?run(action):setConfirm(true)}>{confirm?"Confirm · ":""}{label}</Button>
          </div>
        </>}
    </>}
  </div>;
}
