import { stats, rarities, stages, type Partner } from "@/lib/progression";
import companions from "@/lib/companions.json";
import "./party.css";

export function Companion({ id, active = false, partner, preview }: {
  id: string; active?: boolean; partner?: Partner; preview?: number;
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
    </span>
  );
}

export function DeckLogo() {
  return (
    <svg width="34" height="34" viewBox="0 0 34 34" aria-hidden="true" className="shrink-0">
      <rect x="1" y="1" width="32" height="32" rx="10" fill="var(--control)" />
      <path d="m8 21 9 5 9-5" fill="none" stroke="#c2b8ff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M7.5 13.8c0-.8.4-1.5 1.2-1.9l7.2-3.8a2.4 2.4 0 0 1 2.2 0l7.2 3.8a2 2 0 0 1 1.2 1.9v2.5c0 .8-.4 1.5-1.2 1.9l-7.2 3.7a2.4 2.4 0 0 1-2.2 0l-7.2-3.7a2 2 0 0 1-1.2-1.9z" fill="white" />
      <path d="M14 14v2m6-2v2" stroke="var(--control)" strokeWidth="2.3" strokeLinecap="round" />
    </svg>
  );
}

export function CompanionScene() {
  return (
    <div className="companion-scene" aria-hidden="true">
      <Companion id="dawn" />
      <Companion id="dusk" />
    </div>
  );
}
