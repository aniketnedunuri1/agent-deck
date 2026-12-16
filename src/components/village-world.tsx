import { memo } from "react";
import { BRIDGE, LANDMARKS, ACTIVITY_STOPS, ROADS, STATION_ANCHORS, WORLD_HEIGHT, WORLD_WIDTH } from "./village-map";
import "./village-world.css";

const ink = "#383446";
const river = "M480 -36L616 32 496 92 564 126 552 212 560 300 504 328 544 400 448 448 520 484 340 574 464 636 196 770";
const paving = ROADS.map(road => "M" + road.map(p => p.x + " " + p.y).join("L")).join(" ");
const cliffs = "M-8 144L108 202 272 120 272 -8H-8Z M640 -8V64L752 120 992 0V-8Z M-8 400L104 456 176 420 328 496 220 550 272 576 -8 716Z M1352 308L1272 348 1272 408 1352 448Z M944 764V688L1008 656 1144 724 1352 620V764Z";

// Combine scattered details into a few paths. Integer placement is identical
// on the server and client, even when Missions refreshes during a handoff.
const meadow = Array.from({length: 884}, (_, i) =>
  'M' + (i * 137 % 336) * 4 + ' ' + (i * i * 19 + i * 13) % 189 * 4 +
  (i % 3 ? 'h8v4h-8z' : 'v-6h4v6h4v-4h4v8H' + (i * 137 % 336) * 4 + 'z')
).join("");

const pads = [...STATION_ANCHORS,...Object.values(ACTIVITY_STOPS).flat()];
function Terrain() {
  return <>
    <path fill="#97c86d" d="M0 0H1344V756H0Z"/>
    <path fill="#aad574" d="M0 248L272 112 480 216 216 348Z M592 364L960 180V344L760 444Z M960 164L1288 0H1344V124L1136 228Z M512 600L800 456 1072 592 784 736Z M0 752L224 640 344 700 232 756Z"/>
    <path fill="#77b66a" d={meadow}/>
    <path fill="#b8df7c" transform="translate(36 26)" d={meadow}/>
    <path fill="#5b8862" transform="translate(0 36)" d={cliffs}/>
    <path fill="#866855" transform="translate(0 28)" d={cliffs}/>
    <path fill="#c08a61" transform="translate(0 20)" d={cliffs}/>
    <path fill="#705848" d="M32 182v8l32 16v-8zM160 186v16l12-6v-16zM212 162v8l20-10v-8zM704 100v12l28 14v-12zM860 78v12l36-18V60z"/>
    <path fill="#598654" transform="translate(0 10)" d={cliffs}/>
    <path fill="#c6e881" transform="translate(0 4)" d={cliffs}/>
    <path fill="#82bb67" d={cliffs}/>
    <g fill="none" strokeLinejoin="round">
      <path d={river} stroke="#578962" strokeWidth="64"/>
      <path d={river} stroke="#806958" strokeWidth="56"/>
      <path d={river} stroke="#9debd7" strokeWidth="48"/>
      <path d={river} stroke="#42b8c3" strokeWidth="40"/>
      <path d={river} stroke="#3799b2" strokeWidth="24"/>
      <path className="vw-water" d={river} stroke="#80dce0" strokeDasharray="12 36 4 24" strokeWidth="4"/>
      <path d={paving} stroke="#83ab57" strokeWidth="38"/>
      <path d={paving} stroke="#cea462" strokeWidth="32"/>
      <path d={paving} stroke="#f2ce85" strokeWidth="26"/>
      <path d={paving} stroke="#ffdf99" strokeDasharray="8 28 16 36" strokeWidth="6"/>
    </g>
    <path fill="#dbb274" d={pads.map(({x,y}) => `M${x} ${y+18}l-56-28 56-28 56 28z`).join("")}/>
    <path fill="#ffe1a0" d={pads.map(({x,y}) => `M${x} ${y+14}l-52-26 52-26 52 26z`).join("")}/>
  </>;
}

function Bridge() {
  const [start, end] = BRIDGE;
  return <g transform={`translate(${start.x} ${start.y})`}>
    <path fill={ink} d="M-20 10L20 -10 124 42V52L84 72 -20 20Z"/>
    <path fill="#955840" d="M-20 10L84 62V68L-20 16Z"/>
    {Array.from({length:(end.x-start.x)/8}, (_,i) =>
      <path key={i} transform={`translate(${8*i} ${4*i})`} fill={i%3 ? "#dd9656" : "#f6b765"} d="M-20 10l40-20 7 3-40 20z"/>
    )}
    {[[-20,10],[20,-10],[84,62],[124,42]].map(([x,y]) =>
      <g key={x} transform={`translate(${x} ${y})`}>
        <path fill={ink} d="M-6 6V-20H6V6Z"/>
        <path fill="#b37142" d="M-4 2V-16H2V2Z"/>
        <path fill="#ffce74" d="M-6 -20H6V-16H-6Z"/>
      </g>
    )}
  </g>;
}

const groves = [
  [12,36],[96,52],[182,56],[262,28],[704,50],[936,64],
  [50,100],[136,116],[216,108],[660,108],[746,106],
  [-4,156],[76,168],[196,144],[938,172],[6,230],
  [314,286],[912,446],[20,350],[1012,488],[964,468],
  [64,434],[128,452],[874,496],[934,522],[992,540],
  [-8,492],[222,484],[104,528],[72,610],[196,572],[128,664],[16,724],[456,744],[548,716],
  [988,124],[1040,80],[1248,108],[1308,124],[1316,204],[1296,392],
  [1260,736],[1000,720],[1320,620],[1320,532],[948,246],[980,206],
];

function Pine({index}: {index:number}) {
  const [x,y] = groves[index];
  const dark = index%3 === 0;
  return <g transform={`translate(${x} ${y}) scale(${index%4 === 0 ? 0.75 : 1})`}>
    <path fill="#437854" opacity=".6" d="M-32 0L0 -16 52 0 20 16Z"/>
    <path fill="#573c38" d="M-8 0V-32H8V0Z"/>
    <path fill="#ab6841" d="M-4 -4V-24H0V-4Z"/>
    <g className={index%5 === 0 ? "vw-bough" : undefined}>
      <path fill="#22554a" d="M-36 -24v-12h8v-12h8v-12h-8v-8h8v-12h8v-12h8v-12h8v12h8v12h8v12h8v8h-8v12h8v12h8v12h-12v8h-48v-8z"/>
      <path fill={dark ? "#318365" : "#469955"} d="M-32 -28v-8h8v-12h8v-12h32v16h8v12h4v4h-16v6h-32v-6zM-24 -64h8v-14h8v-10h4v-12h8v12h4v12h8v12h4v4h-12v6h-20v-6h-12z"/>
      <path fill={dark ? "#60b765" : "#98ce58"} d="M-24 -64h8v-14h8v-10h4v-12h8v16h-4v12h-8v8h-8v4h-8zM-32 -28v-8h8v-12h8v-6h8v12h-8v10z"/>
    </g>
  </g>;
}

const roofs = [
  ["#3d537e","#547bc0","#8cbef0"],
  ["#ac473a","#dc6142","#ffab61"],
  ["#8a452f","#c87836","#ffcf66"],
  ["#28606a","#309d92","#80e0bc"],
  ["#623d79","#955a9a","#e397c4"],
  ["#814031","#bb5240","#ffcb70"],
  ["#324569","#50719a","#7bdddd"],
];

function Station({index}: {index:number}) {
  const {x,y} = [...STATION_ANCHORS,LANDMARKS.reading,LANDMARKS.terminal][index];
  const [shade, tile, shine] = roofs[index];
  return <g transform={`translate(${x} ${y})`}>
    {index === 4 && <g transform="translate(38 -138)">
      <path fill={ink} d="M-20 20V-20H-26L0 -72 26 -20H20V20Z"/>
      <path fill="#e397c4" d="M-18 -24L0 -60 18 -24Z"/>
      <path fill="#955a9a" d="M0 -60L18 -24H0Z"/>
      <path fill="#ffd698" d="M-16 -16H16V12H-16Z"/>
      <path fill={ink} d="M-6 -12H6V4H-6Z"/>
    </g>}
    <path fill="#497352" opacity=".55" d="M-72 -58L0 -94 96 -62 14 -20Z"/>
    <path fill={ink} d="M-66 -60V-118L0 -151 66 -118V-60L0 -27Z"/>
    <path fill="#be7e55" d="M2 -34V-88L62 -118V-64Z"/>
    <path fill="#ffe1a1" d="M-62 -64V-116L-32 -132 -2 -86V-34Z"/>
    <path fill="#805043" d="M-60 -64V-112L-54 -109V-68L-8 -45V-86L0 -82V-34Z M4 -34V-84L60 -112V-106L10 -81V-43L60 -68V-62Z"/>
    <path fill={ink} d="M-46 -54V-86L-40 -90  -20 -80V-41Z"/>
    <path fill="#a65a37" d="M-42 -56V-84L-24 -75V-47Z"/>
    <path fill="#ffcc62" d="M-32 -64h5v5h-5z"/>
    <path fill="#c2a18a" d="M-56 -52L-44 -58 -16 -44 -28 -38Z"/>
    <path fill="#775754" d="M-56 -52L-28 -38 -16 -44V-38L-28 -32 -56 -46Z"/>
    {[16,40].map(dx => <g key={dx} transform={`translate(${dx} ${-58-dx/2}) skewY(-26.565)`}>
      <path fill={ink} d="M0 -18H18V6H0Z"/>
      <path fill="#ffb941" d="M3 -15H15V2H3Z"/>
      <path fill="#fff297" d="M3 -15H15V-6H3Z"/>
      <path fill="#754041" d="M8 -16H11V4H8ZM-2 4H20V8H-2Z"/>
    </g>)}
    {index === 3 ? <Observatory/> : <>
      <path fill={ink} d="M-76 -114L-36 -140 32 -174 78 -110V-102L4 -65 -34 -122 -76 -104Z"/>
      <path fill={shade} d="M-32 -136L32 -168 72 -112 8 -80Z"/>
      {[0,1,2,3].map(row => <g key={row} transform={`translate(${row*10-32} ${row*14-136})`}>
        <path fill={tile} d="M0 0L64 -32 72 -21 8 11Z"/>
        <path fill={shine} d={row%2 ? "M8 -4l16-8 3 4-16 8zM40 -20l8-4 3 4-8 4z" : "M24 -12l20-10 3 4-20 10z"}/>
      </g>)}
      <path fill={shine} d="M-72 -114L-34 -136 32 -169 36 -163 -30 -130 -70 -110Z"/>
      <path fill={shade} d="M-34 -136L8 -78 72 -110V-104L6 -71 -36 -130Z"/>
      {index === 0 && <>
        <path fill={ink} d="M-8 -148V-204H-2V-148ZM-48 -116h32v28h-32z"/>
        <path fill="#f45647" d="M-2 -202H38L28 -192 38 -182H-2Z"/>
        <path fill="#ffd36a" d="M-2 -202H38L34 -198H-2ZM-44 -112h24v20h-24z"/>
        <path fill={ink} d="M-34 -110h4v6h6v4h-10z"/>
      </>}
      {(index === 1 || index === 2) && <>
        <g transform={index === 1 ? "translate(6 -108)" : "translate(0 -108)"}>
          {index === 2 && <path className="vw-smoke" fill="#fff7de" d="M-8 -48v-8h4v-6h12v6h4v8zM4 -70h12v-10H4Z"/>}
          <path fill={ink} d="M-10 0V-32H-14V-44H14V-32H10V0Z"/>
          <path fill="#b66a4f" d="M-6 -4V-34H6V-4ZM-10 -36V-40H10V-36Z"/>
          <path fill="#f29f64" d="M-6 -8V-32H-2V-8Z"/>
        </g>
        <path fill="#804a34" d="M-46 -114H-18V-94H-46Z"/>
        <path fill="#ffe19b" d={index === 1 ? "M-34 -110h5v12h-5z" : "M-40 -110h5v12h-5zM-30 -110h5v12h-5z"}/>
        <g transform={index === 2 ? "translate(-154 -48)" : undefined}>
        <path fill={ink} d="M46 -52l20-10 20 10v20l-20 10-20-10z"/>
        <path fill="#edaa57" d="M50 -52l16-8 16 8-16 8zM50 -48l14 7v14l-14-7z"/>
        <path fill="#ab6034" d="M68 -41l14-7v14l-14 7z"/>
        </g>
      </>}
      {index === 5 && <>
        <path fill={ink} d="M-42 -146v-42h74v42zM-52 -116h38v28h-38z"/>
        <path fill="#fff3c7" d="M-36 -182h62v8h-62zM-36 -168h62v6h-62zM-36 -156h62v6h-62z"/>
        <path fill="#56bab6" d="M-42 -186h12v14h-12zM-42 -158h12v12h-12zM-48 -112h6v20h-6z"/>
        <path fill="#ffa64f" d="M20 -172h12v14h-12zM-38 -108h6v16h-6zM-28 -112h8v20h-8z"/>
      </>}
      {index === 6 && <>
        <path fill={ink} d="M-50 -192h96v68h-40v10h18v6h-52v-6h18v-10h-40z"/>
        <path fill="#83d9dc" d="M-44 -186h84v56h-84z"/>
        <path fill="#232840" d="M-40 -182h76v48h-76z"/>
        <path fill="#88f7b7" d="M-28 -174h8v6h8v6h8v8h-8v6h-8v6h-8v-8h8v-6h6v-4h-6v-6h-8zM2 -150h22v8h-22z"/>
      </>}
      {index === 4 && <>
        <path fill={ink} d="M-52 -118H-12V-94H-52Z"/>
        <path fill="#fff3c7" d="M-48 -114h8v3h6v14h-6v-3h-8zM-16 -114h-8v3h-6v14h6v-3h8z"/>
        <path fill="#e3bc76" d="M-8 -80L68 -118V-110L-8 -72Z"/>
      </>}
    </>}
  </g>;
}

function Observatory() {
  return <>
    <path fill={ink} d="M-74 -120L0 -156 74 -120V-108L0 -71 -74 -108Z"/>
    <path fill="#83ccc3" d="M-68 -118L0 -152 68 -118 0 -84Z"/>
    <path fill={ink} d="M-48 -114V-140H-40V-152H-28V-164H-16V-170H16V-164H28V-152H40V-140H48V-114L24 -102H-24Z"/>
    <path fill="#309d92" d="M-42 -118V-138H-34V-150H-24V-160H-12V-166H12V-160H24V-150H34V-138H42V-118L22 -108H-22Z"/>
    <path fill="#80e0bc" d="M-38 -124V-138H-32V-148H-22V-158H-12V-164H0V-150H-10V-136H-18V-124Z"/>
    <path fill="#28606a" d="M0 -164H8V-154H16V-142H24V-108H16V-138H10V-150H0Z"/>
    <g transform="translate(12 -134) rotate(-30)">
      <path fill={ink} d="M0 -10H26V-16H54V16H26V10H0Z"/>
      <path fill="#f29b4f" d="M4 -6H44V6H4ZM30 -12H44V12H30Z"/>
      <path fill="#ffdd7c" d="M4 -6H44V-2H4ZM30 -12H44V-8H30Z"/>
    </g>
  </>;
}

function TestingGrounds() {
  const {x,y} = LANDMARKS.testing;
  return <g transform={`translate(${x} ${y})`}>
    <path fill="#539060" d="M-108 -72L0 -126 108 -72 0 -18Z"/>
    <path fill="#e6c071" d="M-96 -72L0 -120 96 -72 0 -24Z"/>
    <path fill="#80bc6d" d="M-68 -72L0 -106 68 -72 0 -38Z"/>
    {[-72,72].map(dx=><g key={dx} transform={`translate(${dx} -68)`}>
      <path fill={ink} d="M-12 0v-12h6v-96h12v96h6v12z"/>
      <path fill="#f2b155" d="M-2 -8v-96h4v96z"/>
      <path fill="#f65547" d="M6 -108h36l-12 12 12 12H6z"/>
    </g>)}
    <path fill={ink} d="M-80 -144H80V-96H-80Z"/>
    {Array.from({length:9},(_,i)=><path key={i} fill="#fff8d7"
      d={`M${-72+i*16} ${i%2?-120:-136}h16v16h-16z`}/>)}
    <path fill={ink} d="M-28 -100h56v44h-56z"/>
    <path fill="#94ef83" d="M-18 -80h8v8h6v-8h8v-8h8v-6h8v12h-8v8h-8v8h-6v4h-8v-6h-8z"/>
  </g>;
}

export const VillageWorld = memo(function VillageWorld({paused=false}: {paused?:boolean}) {
  return <svg aria-hidden="true" className="village-world" data-paused={paused}
    viewBox={`0 0 ${WORLD_WIDTH} ${WORLD_HEIGHT}`} shapeRendering="crispEdges">
    <Terrain/>
    <Bridge/>
    {[[26,292],[98,396],[168,378],[276,172],[258,198],[456,144],[504,184],
      [632,120],[764,190],[792,306],[692,368],[696,444],[396,490],[374,512],
      [272,456],[214,444],[540,604],[934,358],[700,738],[888,694],[1160,696],[1172,336],[1296,368],[1132,466],[280,638],[84,704],[464,552],[980,616],[800,448],[1220,380],[120,494]].map(([x,y],i) =>
      <g key={x} transform={`translate(${x} ${y})`}>
        <path fill="#558a46" d="M-10 0v-8h4v4h4v8h8v-12h4v8h4v-4h4v8h-28z"/>
        <path fill={i%2 ? "#fff5cc" : "#ff805e"} d="M-10 -8v-6h6v6zM4 -8v-6h6v6zM14 -4v-4h4v4z"/>
      </g>
    )}
    {groves.map((_,i) => <Pine key={i} index={i}/>)}
    {STATION_ANCHORS.map((_,i) => <Station key={i} index={i}/>)}
    <Station index={5}/>
    <Station index={6}/>
    <TestingGrounds/>
    <rect className="vw-night" width={WORLD_WIDTH} height={WORLD_HEIGHT} fill="#282556" opacity="0"/>
  </svg>;
});
