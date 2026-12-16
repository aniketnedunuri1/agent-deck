import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { verify, projectChecks, dependencies } from "./verification.mjs";

const [dir,output,index]=process.argv.slice(2);
const mission=JSON.parse(readFileSync(path.join(dir,"state.json"),"utf8"));
const cwd=mission.workspace;
const git=(...args)=>execFileSync("git",args,{cwd,encoding:"utf8",timeout:10000}).trim();
function validate() {
  if(git("branch","--show-current")!==mission.branch||git("rev-parse","HEAD")!==mission.head||git("status","--porcelain"))
    throw Error("The mission worktree has changed. Inspect the branch before testing again.");
}
try {
  validate();
  const checks=[];
  if(index==="install"||index==="project") {
    if(index==="install"&&!(await dependencies(cwd)).npmLock)throw Error("No npm lockfile in this worktree.");
    await projectChecks(mission,index==="install",()=>false,check=>checks.push(check));
  } else await verify({task:{cwd,resolvedMode:"browser",build:mission.jobs[Number(index)].report},
    dir:output,stopped:()=>false,add:check=>checks.push(check)});
  validate();
  console.log(JSON.stringify({checks}));
} catch(e) {
  console.log(JSON.stringify({error:e.message.slice(-500)}));
}
