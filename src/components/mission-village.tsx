import { Fragment, type CSSProperties } from "react";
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

export function Village({mission,posts,inspect,showQuestion}:Props) {
  const stations=villageStations(mission);
  const questions=unanswered(posts).filter(p=>/^Builder \d+$/.test(p.author));
  return <div className="village-window">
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
