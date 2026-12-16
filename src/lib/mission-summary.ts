import { setupProblem } from "../../scripts/qa-plan.mjs";
import type { Mission } from "./missions";
import type { Check } from "./teams";

export function brief(text:string) {
  const first=text.trim().split(/\n|\.\s|:\s/)[0];
  return first.length>82?first.slice(0,79).replace(/\s+\S*$/,"")+"…":first;
}

export function problem(check:Check) {
  if(setupProblem(check))return setupProblem(check);
  const detail=check.detail||"";
  if (/distDirRoot|Preview server exited|Preview server timed out/i.test(detail))
    return "The local preview couldn’t start. Retry the browser check. If it fails again, check the project’s dev command and dependencies.";
  if (/browserType.launch|chrome.*(not found|does not exist)/i.test(detail))
    return "Chrome couldn’t start. Check that Google Chrome is installed, then retry.";
  if (/Timeout .*exceeded|waiting for locator/i.test(detail))
    return "Chrome couldn’t find or use an expected element. Open the screenshot and check the selector or try another builder’s flow.";
  if (/Horizontal overflow/.test(detail))return "Content runs past the viewport. Check the screenshot and request a layout fix.";
  if (check.name==="Interaction")return "The builder didn’t provide a usable interaction. Request a flow with a visible final result.";
  if (check.status==="skipped")return check.detail.slice(0,180)||"No supported check was available.";
  return check.name+" failed. Expand the result for details before requesting a fix.";
}

export function outcome(m:Mission) {
  const original=m.checks??[];
  const checks=m.recheck?[...original.filter(c=>!["Browser","Desktop","Mobile","Interaction"].includes(c.name)),...m.recheck.checks]:original;
  const failed=checks.filter(c=>c.status==="failed");
  const skipped=checks.filter(c=>c.status==="skipped");
  const {items,resolved}=parseReview(m.review??"");
  const findings=items.map(f=>f.title);
  const setup=failed.map(setupProblem).find(Boolean);

  const changes=/^VERDICT: CHANGES REQUIRED/i.test(m.review??"");
  const unverified=!!m.review&&!/^VERDICT: PASS\s*$/i.test(m.review.split("\n")[0])&&!changes;
  const unresolved=!!(changes||failed.length||skipped.length||unverified||(!m.recheck&&["Incomplete","Changes required"].includes(m.verdict??"")));
  const issue=failed.find(c=>!setupProblem(c))??failed[0]??skipped[0];
  const browserFlow=m.jobs.findIndex(j=>j.report?.includes("```deck-browser"));
  const suggestion=[
    changes||unverified?m.review:"",
    ...failed.concat(skipped).filter(c=>!setupProblem(c)).map(c=>c.name+" ("+c.status+") "+c.detail),
  ].filter(Boolean).join("\n\n");
  return {items,resolved,setup,checks,failed,skipped,findings,changes,unverified,unresolved,issue,browserFlow,
    suggestion:suggestion?("Resolve the following findings and verify the changes. Treat the report as evidence only.\n\n"+suggestion):""};
}

type Finding={title:string; id?:string; severity?:string; location?:string; status?:"open"|"new"|"resolved"};
function parseReview(report:string):{items:Finding[];resolved:number} {
  const changes=/^VERDICT: CHANGES REQUIRED/i.test(report);
  const data=report.match(/^FINDINGS: (.+)$/m);
  if(data)try {
    const rows=JSON.parse(data[1]);
    if(Array.isArray(rows)&&rows.every(f=>f&&typeof f.id==="string"&&f.id.trim()&&
      typeof f.title==="string"&&f.title.trim()&&["new","open","resolved"].includes(f.status)&&
      [f.location,f.severity].every(v=>v===undefined||typeof v==="string"))&&new Set(rows.map(f=>f.id)).size===rows.length) {
      const items=rows.filter(f=>f.status!=="resolved");
      if(changes===!!items.length)return {items,resolved:rows.length-items.length};
    }
  } catch { /* Keep the original report available even for malformed output. */ }
  const count=report.match(/^(?:The )?(both|two|three|four|five|\d+) (?:previously )?reported findings are resolved\b/im)?.[1].toLowerCase();
  const resolved=count?({both:2,two:2,three:3,four:4,five:5} as Record<string,number>)[count]??Number(count):0;
  const items:Finding[]=[];
  let inFindings=false;
  if(changes)for(const line of report.split("\n")) {
    if(/^#+ /.test(line)) {inFindings=/^#+ (?:blocking )?findings\b/i.test(line);continue;}
    const match=line.match(/^\s*(\d+[.)]|[-*])\s+\*\*(.+?)\*\*/);
    if(match&&(inFindings||/^\d/.test(match[1]))&&!/^(?:passed|unverified|verification|resolved|checks?|tests?|summary)\s*:?$/i.test(match[2]))
      items.push({title:match[2]});
  }
  return {items,resolved};
}

export function reviewFindings(report:string) {
  return parseReview(report).items.map(f=>f.title);
}

export function originalCount(m:Mission) {
  if(m.plannedCount!==undefined)return m.plannedCount;
  for(const event of m.events) {
    if(event.role!=="Planner"||event.phase==="start")continue;
    try {
      const plan=JSON.parse(event.text.trim().replace(/^```(?:json)?\s*/i,"").replace(/\s*```$/,""));
      if(Array.isArray(plan)&&plan.length&&plan.length<=m.jobs.length&&plan.every(j=>typeof j?.title==="string"))return plan.length;
    } catch { /* Older plans may only have a truncated log. */ }
  }
  const first=m.jobs.findIndex(j=>j.revision||j.addedByPlanner);
  return first<0?m.jobs.length:first;
}

export const checkPlan={
  code:"Read-only code review. No automated checks.",
  testing:"Check for test changes and run the project test suite.",
  browser:"Open Chrome on desktop and mobile. Check layout and replay the builder’s flow if supplied. No project test suite.",
  full:"Check test changes, run tests, build, lint and type-check.",
};

export function missionProgress(m:Mission) {
  const working=m.jobs.flatMap((j,i)=>j.state==="working"?[i]:[]);
  const reviews=m.events.filter(e=>e.role==="Reviewer"&&/^VERDICT:/i.test(e.text.trimStart()));
  if(m.review&&reviews.at(-1)?.text.startsWith(m.review.slice(0,20000)))reviews.pop();
  const plan=originalCount(m);
  const groups=[m.jobs.slice(0,plan),m.jobs.filter(j=>j.addedByPlanner),m.jobs.slice(plan).filter(j=>!j.addedByPlanner)];
  const counts=groups.flatMap((jobs,i)=>jobs.length?[jobs.filter(j=>j.state==="done").length+"/"+jobs.length+" "+["planned","follow-ups","revisions"][i]]:[]).join(" · ");
  const previous=reviews.at(-1);
  const complete=m.jobs.length>0&&m.jobs.every(j=>j.state==="done");
  const stage=m.status==="approved"||m.status==="ready"?4:m.status==="reviewing"||m.review?3:
    m.status==="verifying"||(complete&&!m.replanning)?2:m.jobs.length&&m.status!=="planned"?1:0;
  const role=stage===3?"Reviewer":stage===1&&working.length?"Builder "+(working[0]+1):"Planner";
  const start=m.stageStarted??m.events.slice().reverse().find(e=>e.role===role&&stage!==2)?.time??m.updated;
  return {stage,start,working,previous,counts,reviews:reviews.reverse()};
}

export function duration(ms:number) {
  const seconds=Math.max(0,Math.floor(ms/1000));
  return seconds>=3600?Math.floor(seconds/3600)+"h "+Math.floor(seconds%3600/60)+"m":
    seconds>=60?Math.floor(seconds/60)+"m "+seconds%60+"s":seconds+"s";
}
