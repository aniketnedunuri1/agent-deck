import { VillageWorld } from "./village-world";
import { VillageCharacter } from "./village-characters";
import { LANDMARKS, STATION_ANCHORS, WORLD_WIDTH, WORLD_HEIGHT, type VillagePoint } from "./village-map";
import { villageFrame, villageRoutes, type VillageRoute } from "./village-routes";
import { Fragment, memo, useEffect, useId, useRef, useState, type CSSProperties, type Ref } from "react";
import type { Mission } from "@/lib/missions";
import { Companion } from "./party";
import { unanswered, villageStations, type Post } from "./village-state";

const positions=["11%","29.75%","48.75%","73.5%","90%"];
const sprites=["d","a","g","c","e"];
const roles=["planner","builder","builder","qa","reviewer"];

type Props = {
  mission?:Mission;
  posts:Post[];
  inspect:(role:string)=>void;
  showQuestion:(id:string)=>void;
};

export function ClassicVillage({mission,posts,inspect,showQuestion,ref}:Props & {ref?:Ref<HTMLDivElement>}) {
  const stations=villageStations(mission);
  const questions=unanswered(posts).filter(p=>/^Builder \d+$/.test(p.author));
  return <div className="village-window" ref={ref}>
    <div className="village" role="group" aria-label="Mission village">
      {stations.map(({role,state,work,from},i)=>{
        const active=state==="working";
        const attrs={
          "data-role":roles[i], "data-slot":i, "data-state":state,
          style:{"--home-x":positions[i],"--from-x":i===0?"5%":positions[from]} as CSSProperties,
        };
        const inspectProps={
          disabled:!mission, onClick:()=>inspect(role),
          title:mission?[role,state,work].join(" · "):role,
          "aria-description":mission?[state,work].join(" · "):undefined,
        };
        // Questions from earlier waves remain reachable at the planner.
        const question=questions.findLast(p=>p.author===role || (i===0&&!stations.some(s=>s.role===p.author)));
        return <Fragment key={i}>
          <button type="button" className="village-building" aria-label={"Inspect "+role}
            data-active={active} {...attrs} {...inspectProps}/>
          <button key={role} type="button" className="traveler" aria-label={role}
            data-moving={active} {...attrs} {...inspectProps}>
            <Companion id={sprites[i]} active={active}/>
          </button>
          <button type="button" className="station" data-active={active} {...attrs} {...inspectProps}>
            <span>{role}</span>{mission&&<small className="capitalize">{state}</small>}
          </button>
          {question&&<button type="button" {...attrs}
            className="village-question absolute top-[4%] left-[var(--home-x)] z-3 grid size-7 -translate-x-1/2 cursor-pointer place-items-center rounded-full border-2 border-indigo-950 bg-amber-300 font-bold text-indigo-950 shadow-sm hover:bg-amber-100"
            aria-label={"Open unanswered question from "+question.author+" on the mission board"}
            title={question.author+" · "+question.text} onClick={()=>showQuestion(question.id)}>?</button>}
        </Fragment>;
      })}
    </div>
  </div>;
}

const position=({x,y}:VillagePoint)=>({left:x/WORLD_WIDTH*100+"%",top:y/WORLD_HEIGHT*100+"%"});
const Person=memo(VillageCharacter);
// Leave room below the archive for both reading badges, including at minimum zoom.
const landmarks=[
  {name:"Archive",point:LANDMARKS.reading,offset:200},
  {name:"Terminal",point:LANDMARKS.terminal,offset:120},
  {name:"Test grounds",point:LANDMARKS.testing,offset:184},
];

// Only the traveling sprite samples the monotonic clock between snapshots.
function Traveler({route,paused,inspect}:{route:VillageRoute;paused:boolean;inspect:Props["inspect"]}) {
  const [time,setTime]=useState(route.startedAt);
  const {station,role,startedAt,endsAt,heldAt}=route;
  useEffect(()=>{
    if(paused||heldAt!==undefined||endsAt<=startedAt)return;
    let id=requestAnimationFrame(step);
    function step(now:number) {
      setTime(now);
      if(now<endsAt)id=requestAnimationFrame(step);
    }
    return ()=>cancelAnimationFrame(id);
  },[paused,startedAt,endsAt,heldAt]);
  const frame=villageFrame(route,paused?endsAt:Math.max(time,startedAt));
  const away=route.destination!==STATION_ANCHORS[station];
  return <button type="button" className="living-person" style={{...position(frame),zIndex:frame.y}}
    disabled={route.state==="idle"} aria-label={role} tabIndex={-1} title={[role,route.activity].filter(Boolean).join(" · ")} onClick={()=>inspect(role)}>
    {frame.pose==="carry"&&route.sourceRole&&<span className="living-parcel">From {route.sourceRole}</span>}
    {away&&(frame.pose==="work"||frame.pose==="wait")&&
      <span className="living-away">{role}<small>{frame.pose==="wait"?"Question":route.activity}</small></span>}
    <Person station={station} pose={frame.pose} direction={frame.direction} paused={paused}/>
  </button>;
}

type ViewProps=Props & {classic:boolean;setClassic:(classic:boolean)=>void;active?:boolean};

export function Village({classic,setClassic,active=true,...props}:ViewProps) {
  const {mission,posts,inspect,showQuestion}=props;
  const descriptionId=useId();
  const viewport=useRef<HTMLDivElement>(null);
  const [visible,setVisible]=useState<boolean>();
  const [reduced,setReduced]=useState(true);
  const [expanded,setExpanded]=useState(false);
  const [zoom,setZoom]=useState(1);
  const drag=useRef<{x:number;y:number;left:number;top:number;moved:boolean}|null>(null);
  useEffect(()=>{
    const media=window.matchMedia("(prefers-reduced-motion: reduce)");
    let intersecting=!window.IntersectionObserver;
    const update=()=>{
      setVisible(intersecting&&!document.hidden);
      setReduced(media.matches);
    };
    const observer=window.IntersectionObserver && new IntersectionObserver(([entry])=>{
      intersecting=entry.isIntersecting;
      update();
    });
    if(observer)observer.observe(viewport.current!);
    else update();
    document.addEventListener("visibilitychange",update);
    media.addEventListener("change",update);
    return ()=>{
      observer?.disconnect();
      document.removeEventListener("visibilitychange",update);
      media.removeEventListener("change",update);
    };
  },[classic]);
  const paused=!active||!visible||reduced;
  // Sample the same clock as requestAnimationFrame only on new snapshots.
  // Stable trips retain absolute leg times across mission and board polls.
  // Until visibility is known, render a static preview without consuming the
  // first trip. Later hidden snapshots do consume trips, including in Classic.
  const instant=paused||classic;
  const [snapshot,setSnapshot]=useState(()=>({
    mission,posts,instant,visible,routes:villageRoutes(mission,posts,0,[],true),
  }));
  if(snapshot.mission!==mission||snapshot.posts!==posts||snapshot.instant!==instant||snapshot.visible!==visible) {
    const previous=snapshot.visible===undefined?[]:snapshot.routes;
    const frameTime=Number(document.timeline?.currentTime ?? 0);
    setSnapshot({mission,posts,instant,visible,routes:villageRoutes(mission,posts,frameTime,previous,instant,!visible||!active||classic)});
  }
  const {routes}=snapshot;

  function resize(next:number) {
    const el=viewport.current!;
    const ratio=next/zoom;
    const left=(el.scrollLeft+el.clientWidth/2)*ratio-el.clientWidth/2;
    const top=(el.scrollTop+el.clientHeight/2)*ratio-el.clientHeight/2;
    el.style.setProperty("--zoom",String(next));
    el.scrollTo(next===1?0:left,next===1?0:top);
    setZoom(next);
  }

  return <div className="living-shell" data-paused={paused} data-expanded={active&&!classic&&expanded}>
    <div className="living-tools" role="group" aria-label="Village view">
      <button type="button" aria-pressed={!classic} onClick={()=>setClassic(false)}>Living</button>
      <button type="button" aria-pressed={classic} onClick={()=>{setExpanded(false);setZoom(1);setClassic(true);}}>Classic</button>
      {!classic&&<>
        {mission&&<button type="button" aria-pressed={expanded} onClick={()=>{resize(1);setExpanded(!expanded);}}>
          {expanded?"Collapse":"Expand"}
        </button>}
        <button type="button" className="living-minus" aria-label="Zoom out" disabled={zoom<=1} onClick={()=>resize(zoom-.5)}>−</button>
        <button type="button" aria-label="Zoom in" disabled={zoom>=3} onClick={()=>resize(zoom+.5)}>+</button>
        <button type="button" title="Reset zoom and position" onClick={()=>resize(1)}>Reset</button>
      </>}
    </div>
    {classic?<ClassicVillage {...props} ref={viewport}/>:<>
      {mission&&<dl className="living-key" aria-label="Village locations">
        <div><dt>Archive</dt><dd>Read or search</dd></div>
        <div><dt>Workshop</dt><dd>Edit files</dd></div>
        <div><dt>Test grounds</dt><dd>Run checks</dd></div>
        <div><dt>Terminal</dt><dd>Other commands</dd></div>
      </dl>}
      {routes.some(r=>r.activity)&&<div className="living-activities">
        {routes.map(r=>r.activity&&<button type="button" key={r.role} onClick={()=>inspect(r.role)}>
          {r.role} · {r.activity}
        </button>)}
      </div>}
      <div ref={viewport} className="living-viewport" role="group" tabIndex={0}
        aria-label="Mission village. Drag or use arrow keys to pan. Select an agent to inspect."
        onKeyDown={e=>{
          const dx=Number(e.key==="ArrowRight")-Number(e.key==="ArrowLeft");
          const dy=Number(e.key==="ArrowDown")-Number(e.key==="ArrowUp");
          if(dx||dy){e.preventDefault();e.currentTarget.scrollBy(dx*64,dy*64);}
        }}
        onPointerDown={e=>{
          const el=e.currentTarget;
          drag.current=e.pointerType==="mouse"&&e.button===0?
            {x:e.clientX,y:e.clientY,left:el.scrollLeft,top:el.scrollTop,moved:false}:null;
        }}
        onPointerMove={e=>{
          const d=drag.current,el=e.currentTarget;
          if(!d||!(e.buttons&1))return;
          const dx=e.clientX-d.x,dy=e.clientY-d.y;
          if(!d.moved&&Math.hypot(dx,dy)<5)return;
          d.moved=true;
          el.setPointerCapture(e.pointerId);
          el.scrollTo(d.left-dx,d.top-dy);
        }}
        onPointerCancel={()=>{drag.current=null;}}
        onClickCapture={e=>{if(e.detail&&drag.current?.moved)e.stopPropagation();drag.current=null;}}>
        <div className="living-map">
          <VillageWorld paused={paused}/>
          {landmarks.map(({name,point,offset})=>
            <span className="living-landmark" key={name} style={position({...point,y:point.y-offset})}>{name}</span>)}
          {routes.map(route=>{
            const {station,role,state,work,questions}=route;
            const away=route.destination!==STATION_ANCHORS[station];
            const source=state==="working"&&route.sourceRole?"From "+route.sourceRole:undefined;
            const label=[role,state,work,route.activity].filter(Boolean).join(" · ");
            return <Fragment key={station}>
              <Traveler key={route.attempt} route={route} paused={paused} inspect={inspect}/>
              <div className="living-stop" style={position(STATION_ANCHORS[station])}>
                <button type="button" className="living-sign" disabled={state==="idle"} data-state={away?"away":state}
                  title={source?label+" · "+source:label} aria-label={"Inspect "+label} aria-describedby={source?descriptionId+station:undefined}
                  onClick={()=>inspect(role)}>
                  {away?"Workshop "+station:role}{mission&&!away&&<small>{state}</small>}
                </button>
                {source&&<span hidden id={descriptionId+station}>{source}</span>}
                {!!questions.length&&<button type="button" className="living-query" title={questions[0].text}
                  aria-label={"Open unanswered question from "+questions[0].author}
                  onClick={()=>showQuestion(questions[0].id)}>?</button>}
              </div>
            </Fragment>;
          })}
        </div>
      </div>
      {routes.flatMap(r=>r.questions).map(q=><button type="button" className="living-question" key={q.id}
        onClick={()=>showQuestion(q.id)}><strong>{q.author} asks</strong> {q.text}</button>)}
    </>}
  </div>;
}
