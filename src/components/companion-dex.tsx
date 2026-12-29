"use client";

import { deckFetch } from "@/lib/client";
import { useState } from "react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { agentInfo } from "@/lib/types";
import { odds, rarities, rewards, rewardKeys, stats, stages, thresholds, type Partner, type Reward } from "@/lib/progression";
import { Companion } from "./party";

export function CompanionDex({ partners, selected, select, reload, shared }: {
  shared?: boolean;
  partners: Partner[];
  selected: string;
  select: (id: string) => void;
  reload?: () => Promise<void>;
}) {
  const sorted = [...partners].sort((a,b) => stats(b).xp - stats(a).xp || a.project.localeCompare(b.project));
  const current = sorted.find(p => p.id === selected) ?? sorted[0];
  return (
    <Dialog open onOpenChange={open => { if (!open) select(""); }}>
      <DialogContent className="dex sm:max-w-3xl">
        <div>
          <DialogTitle>Companion Dex</DialogTitle>
          <DialogDescription>{reload
            ? "One companion per project and agent. All chats in a repo share progress for that agent."
            : "This workspace shows progress recorded by Agent Deck on the host. Confirm milestones in the desktop app."}</DialogDescription>
        </div>
        {current ? <div className="dex-grid">
          <div className="dex-list">
            {sorted.map(p => (
              <button key={p.id} aria-pressed={p.id === current.id} onClick={()=>select(p.id)} title={p.project}>
                <Companion id={p.id} partner={p}/>
                <span><strong>{shared ? p.project : p.project.split("/").pop() || "/"}</strong>
                  <small>{agentInfo(p.agent).label} · Lv. {stats(p).level}</small></span>
              </button>
            ))}
          </div>
          <Profile shared={shared} key={current.id} partner={current} reload={reload}/>
        </div> : <p>Open a session in a project to meet your first companion.</p>}
      </DialogContent>
    </Dialog>
  );
}

function Profile({partner:p, reload, shared}: {shared?: boolean; partner:Partner; reload?:()=>Promise<void>}) {
  const [kind, change] = useState<Reward>("test");
  const [ref, edit] = useState("");
  const [busy, setBusy] = useState(false);
  const info = stats(p);
  return (
    <div className="dex-profile">
      <div className="dex-hero">
        <Companion id={p.id} partner={p} active/>
        <div>
          <h3>{info.name} <small>Lv. {info.level}</small></h3>
          <p>{rarities[info.rarity]} · {stages[info.stage]} stage</p>
          <small>{agentInfo(p.agent).label} · {p.project}</small>
        </div>
      </div>
      <div className="flex justify-between gap-2"><strong>{info.xp} XP</strong>
        <span>{info.next ? `${info.next-info.xp} XP to ${stages[info.stage+1]}` : "Fully evolved"}</span></div>
      <progress aria-label="Evolution progress" value={info.progress} max={1}/>
      <div className="dex-path">
        {stages.map((stage,i)=><div key={stage} data-locked={i>info.stage}>
          <Companion id={p.id} partner={p} preview={i}/>
          <strong>{stage}</strong><small>{thresholds[i]} XP</small>
        </div>)}
      </div>
      <p><strong>{p.turns} completed turns</strong> · {p.turns*10} XP</p>
      <p>{info.traits.length ? info.traits.join(" · ") : "No traits unlocked yet"}</p>
      <div className="dex-counts">
        {rewardKeys.map(k=><span key={k}>{rewards[k].label} <b>{p.bonuses[k] ?? 0}</b></span>)}
      </div>
      {reload && <details>
        <summary>Confirm a milestone</summary>
        <form onSubmit={async e=>{
          e.preventDefault();
          if (busy || !ref.trim()) return;
          setBusy(true);
          try {
            const request = shared ? deckFetch : fetch;
            const res = await request("/api/companions", { method:"POST", headers:{"x-agent-deck":"1","Content-Type":"application/json"},
              body:JSON.stringify({id:p.id,kind,ref}) });
            if (!res.ok) throw new Error((await res.json()).error);
            edit("");
            await reload();
            toast.success(`+${rewards[kind].xp} XP for ${info.name}`);
          } catch (e) { toast.error(e instanceof Error ? e.message : "Could not save milestone"); }
          finally { setBusy(false); }
        }}>
          <p>Only confirm work you verified. Use the same reference each time to prevent duplicate credit.</p>
          <select aria-label="Milestone" value={kind} onChange={e=>change(e.target.value as Reward)}>
            {rewardKeys.map(k=><option key={k} value={k}>{rewards[k].label} (+{rewards[k].xp} XP)</option>)}
          </select>
          <input required maxLength={200} aria-label="Milestone reference" placeholder="Commit, PR, issue or run ID" value={ref} onChange={e=>edit(e.target.value)}/>
          <button disabled={busy || !ref.trim()}>Confirm +{rewards[kind].xp} XP</button>
        </form>
      </details>}
      <details>
        <summary>How XP, traits and rarity work</summary>
        <p>Codex and Claude earn 10 XP per recorded completed turn.{!shared && " Open a longer history window to count older chats."} Other agents earn milestone XP. Every 50 XP adds a level.</p>
        <p>Confirm the same type of milestone three times to unlock its trait. {rewardKeys.map(k=>rewards[k].label + " → " + rewards[k].trait).join(" · ")}. Night owl takes five turns completed between 10 pm and 5 am. Codex earns Speedster when at least five turns and half of all turns finish within a minute.</p>
        <p>Rarity stays fixed through evolution. {rarities.map((r,i)=>r+" "+odds[i]+"%").join(" · ")}</p>
      </details>
    </div>
  );
}
