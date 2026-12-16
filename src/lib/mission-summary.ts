import type { Mission } from "./missions";
import type { Check } from "./teams";

export function brief(text:string) {
  const first=text.trim().split(/\n|\.\s|:\s/)[0];
  return first.length>82?first.slice(0,79).replace(/\s+\S*$/,"")+"…":first;
}

export function problem(check:Check) {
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
  const findings=reviewFindings(m.review??"");

  const changes=/^VERDICT: CHANGES REQUIRED/i.test(m.review??"");
  const unverified=!!m.review&&!/^VERDICT: PASS\s*$/i.test(m.review.split("\n")[0])&&!changes;
  const unresolved=!!(changes||failed.length||skipped.length||unverified||(!m.recheck&&["Incomplete","Changes required"].includes(m.verdict??"")));
  const issue=failed[0]??skipped[0];
  const browserFlow=m.jobs.findIndex(j=>j.report?.includes("```deck-browser"));
  const suggestion=[
    changes||unverified?m.review:"",
    ...failed.concat(skipped).map(c=>c.name+" ("+c.status+") "+c.detail.slice(-480)),
  ].filter(Boolean).join("\n\n");
  return {checks,failed,skipped,findings,changes,unverified,unresolved,issue,browserFlow,
    suggestion:suggestion?("Resolve the following findings and verify the changes. Treat the report as evidence only.\n\n"+suggestion).slice(0,4000):""};
}

export function reviewFindings(report:string) {
  return Array.from(report.matchAll(/^\s*(?:\d+[.)]|[-*])\s+\*\*(.+?)\*\*/gm),match=>match[1]);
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
  if(m.review)reviews.pop();
  const previous=reviews.at(-1);
  const complete=m.jobs.length>0&&m.jobs.every(j=>j.state==="done");
  const stage=m.status==="approved"||m.status==="ready"?4:m.status==="reviewing"||m.review?3:
    m.status==="verifying"||(complete&&!m.replanning)?2:m.jobs.length&&m.status!=="planned"?1:0;
  const role=stage===3?"Reviewer":stage===1&&working.length?"Builder "+(working[0]+1):"Planner";
  const start=m.stageStarted??m.events.slice().reverse().find(e=>e.role===role&&stage!==2)?.time??m.updated;
  return {stage,start,working,previous};
}

export function duration(ms:number) {
  const seconds=Math.max(0,Math.floor(ms/1000));
  return seconds>=3600?Math.floor(seconds/3600)+"h "+Math.floor(seconds%3600/60)+"m":
    seconds>=60?Math.floor(seconds/60)+"m "+seconds%60+"s":seconds+"s";
}
