import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Mission } from "../missions";

type Pull={
  number:number; state:string; merged_at?:string; draft?:boolean;
  head:{ref:string;sha:string;repo?:{full_name:string}};
  base:{ref:string;repo:{full_name:string}};
};
type Input={step:string;head:string;repo?:string;base?:string;number?:number;title?:string;body?:string};
type Run=(...args:string[])=>Promise<string>;

function commands(cwd:string):Run {
  return async (tool,...args)=>{
    try {
      const {stdout}=await promisify(execFile)("/bin/zsh",["-lc",'exec "$@"',"deck",tool,...args],{
        cwd,timeout:45000,maxBuffer:4_000_000,env:{...process.env,GIT_TERMINAL_PROMPT:"0",GH_PROMPT_DISABLED:"1"}
      });
      return stdout.trim();
    } catch(err) {
      const {stderr="",stdout=""}=err as {stderr?:string;stdout?:string};
      if(tool==="gh"&&args[1]?.endsWith("/pulls")&&args[1].includes("/commits/")&&/HTTP (422|404)/.test(stderr))return "[]";
      let reason="";
      try { reason=JSON.parse(stdout).message; } catch { /* No GitHub response. */ }
      throw Error(tool==="git"?"Git failed. Check origin, credentials and branch permissions.":
        reason||"GitHub unavailable. Check gh auth status and repository access.");
    }
  };
}

export async function deliver(m:Mission,input:Input,run:Run=commands(m.cwd)) {
  if(m.status!=="approved"||!m.head||m.head!==input.head||!/^mission\/[a-f0-9-]+$/.test(m.branch))
    throw Error("Refresh and approve the current mission commit first.");
  const ref="refs/heads/"+m.branch;
  if(await run("git","rev-parse",ref)!==m.head)throw Error("The local branch changed after approval.");
  const origin=await run("git","remote","get-url","--push","--all","origin");
  const repo=origin.match(/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?$/i)?.[1];
  if(!repo||repo.split("/").some(s=>/^\.+$/.test(s)))throw Error("Use one github.com HTTPS or SSH push URL for origin.");
  const api=async (suffix:string,...args:string[])=>JSON.parse(await run("gh","api","repos/"+repo+suffix,"--hostname","github.com",...args));
  const metadata=await api("");
  const base:string=metadata.default_branch;
  if(!base||base===m.branch||metadata.full_name?.toLowerCase()!==repo.toLowerCase())throw Error("Check the GitHub repository and default branch.");
  if(input.step!=="status"&&(input.repo!==repo||input.base!==base))throw Error("The destination changed. Refresh before continuing.");
  const target={repo,base,branch:m.branch,head:m.head};
  const describe=(p:Pull)=>({
    number:p.number,url:"https://github.com/"+repo+"/pull/"+p.number,
    state:p.merged_at?"merged":p.state,branch:p.head.ref,base:p.base.ref,
    exact:p.base.ref===base&&p.base.repo.full_name===metadata.full_name&&p.head.repo?.full_name===metadata.full_name&&
      p.head.ref===m.branch&&p.head.sha===m.head&&!p.draft,
  });
  const matches:Pull[]=await api("/commits/"+m.head+"/pulls");
  const linked=matches.find(p=>p.base.repo.full_name===metadata.full_name&&(p.state==="open"||p.merged_at));
  const list:Pull[]=await api("/pulls?head="+encodeURIComponent(repo.split("/")[0]+":"+m.branch)+"&state=open");
  const pull=list.find(p=>p.head.repo?.full_name===metadata.full_name&&p.head.ref===m.branch)??linked;
  const remote=(await run("git","ls-remote","--heads",origin,ref)).split(/\s/)[0];
  const result={...target,pushed:remote===m.head,conflict:!!remote&&remote!==m.head,pull:pull&&describe(pull)};
  if(input.step==="status")return result;
  if(input.step==="merge"){
    if(!pull||!result.pull?.exact||pull.number!==input.number||pull.state!=="open"||!result.pushed)
      throw Error("Only an open PR for the exact approved branch and commit can be merged here.");
    const merged=await api("/pulls/"+pull.number+"/merge","-X","PUT","-f","sha="+m.head);
    if(!merged.merged)throw Error("GitHub did not merge this PR. Check its requirements.");
    return {...result,pull:{...result.pull,state:"merged"}};
  }
  if(pull||result.conflict)throw Error("An existing pull request or different remote commit needs attention. Refresh GitHub.");
  if(input.step==="push"){
    if(!result.pushed)await run("git","push",origin,m.head+":"+ref);
    return {...result,pushed:true};
  }
  if(input.step==="create"&&result.pushed&&typeof input.title==="string"&&input.title.trim()&&input.title.length<=150&&typeof input.body==="string"&&input.body.length<=6000){
    const created=await api("/pulls","-X","POST","-f","head="+m.branch,"-f","base="+base,"-f","title="+input.title.trim(),"-f","body="+input.body);
    return {...result,pull:describe(created)};
  }
  throw Error("Push the approved commit and supply a PR title first.");
}
export type Delivery=Awaited<ReturnType<typeof deliver>>;
