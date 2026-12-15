import { Check, Zap, TriangleAlert } from "lucide-react";
import type { DISPLAY } from "@/lib/client";
import { stats, rarities, stages, type Partner } from "@/lib/progression";
import companions from "@/lib/companions.json";
import "./party.css";

export function Companion({ id, active = false, partner, preview, state }: {
  id: string; active?: boolean; partner?: Partner; preview?: number; state?: keyof typeof DISPLAY;
}) {
  const info = partner && stats(partner);
  const stage = preview ?? info?.stage ?? 2;
  const rarity = info?.rarity ?? 0;
  const index = info?.index ?? Array.from(id).reduce((n,c) => (n*31+c.charCodeAt(0)) >>> 0,0) % companions.length;
  return (
    <span aria-hidden className={active ? "buddy working" : "buddy"} data-stage={stage} data-rarity={rarity}
      title={info && `${info.name} · ${rarities[rarity]} · ${stages[stage]} · ${info.xp} XP`}>
      {stage === 0 ? (
        <svg viewBox="0 0 24 24" shapeRendering="crispEdges">
          <path fill="#241e42" d="M10 4h4v2h2v2h2v4h1v6h-2v2h-2v1H9v-1H7v-2H5v-6h1V8h2V6h2z"/>
          <path fill="#fff2ce" d="M10 6h4v2h2v4h1v5h-2v2H9v-2H7v-5h1V8h2z"/>
          <path fill="#ad8add" d="M9 9h3v3H9zm4 5h4v3h-4zm-6 1h2v2H7z"/>
        </svg>
      ) : (
        <span style={{backgroundImage: `url(${companions[index]})`}}>
          {stage >= 3 && <svg viewBox="0 0 24 24" shapeRendering="crispEdges">
            {stage >= 4 && <path fill="#ffcb44" stroke="#2a2044" strokeWidth=".7" d="M7 5 6 0l4 2 2-3 2 3 4-2-1 5z"/>}
            <path fill={stage === 5 ? "#ffdc57" : "#ff5b63"} stroke="#291c42" strokeWidth=".7" d="M7 15h10v2h-1l3 2-2 2-4-4H7z"/>
          </svg>}
        </span>
      )}
      {(rarity >= 2 || stage === 5) && <i>✦</i>}
      {state === "input" && <b className="signal input">!</b>}
      {state === "waiting" && <b className="signal idle">z</b>}
      {state === "running" && <b className="signal running"><Zap size={13} fill="currentColor"/></b>}
      {state === "done" && <b className="signal done"><Check size={13} strokeWidth={3}/></b>}
      {state === "error" && <b className="signal error"><TriangleAlert size={13}/></b>}
    </span>
  );
}

export function DeckLogo() {
  return <svg viewBox="0 0 30 26" width="34" aria-hidden shapeRendering="crispEdges">
    <path fill="#14152b" d="M4 3h22v2h2v16h-2v2H4v-2H2V5h2z"/>
    <path fill="#ffbc46" d="M4 6h22v14H4z"/>
    <path fill="#fff197" d="M4 5h22v3H4z"/>
    <path fill="#25243f" d="M6 9h18v9H6z"/>
    <path fill="#99f6ee" d="M10 11h3v5h-3zm7 0h3v5h-3z"/>
  </svg>;
}
