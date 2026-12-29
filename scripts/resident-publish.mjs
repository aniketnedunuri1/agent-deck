import { github, oid, taskGit } from "./resident-git.mjs";
import { ensure, sourceGit, inspectChanges, tip } from "./resident-handoff.mjs";

export const permitted=(list,id)=>(list || "").split(",").includes(String(id));
export function publicationAllowed(repo,action,env=process.env) {
  ensure(permitted(env.DECK_PUBLISH_REPOSITORIES,repo.id),"Publishing is not enabled for this repository.");
  if (action==="main") ensure(repo.branch==="main" && permitted(env.DECK_MAIN_REPOSITORIES,repo.id),
    "Use a branch and pull request for this project.");
}

// Each mutation requires a UI decision or an explicit chat command. After an
// uncertain response, verification performs reads only.
export async function publish(op,options={}) {
  const {authorize=github,env=process.env,signal,local,check=()=>{}}=options;
  const {repo,action,commit,branch,review}=op;
  ensure(branch==="deck/review-"+op.id && /^[a-f0-9-]{36}$/.test(op.id),"Unknown delivery branch.");
  publicationAllowed(repo,action,env);
  const read=await authorize(repo,"read",env);
  const task=await sourceGit(op,options);
  const git=(args,opts)=>taskGit(task,args,{...opts,signal});
  const current=(ref,auth=read)=>tip(task,repo,auth,ref,signal);
  const base=await current(repo.branch);
  const destination=await current(branch);
  const verify=async()=>{
    const latest=await inspectChanges(task,op,read,signal);
    ensure(["tree","head","base","remote","branch"].every(k=>latest[k]===review[k]),"Workspace or remote changed. Refresh the review.");
    ensure(review.base===base && review.remote===base,"The source has diverged. Review against the current base.");
    check();
  };
  if (action==="commit") {
    ensure(!local || local.files==="write","Approve writes to this Mac project before committing.");
    await verify();
    ensure(!destination && review.files.length,"No new branch or changes to commit.");
    const created=await git(["commit-tree",review.tree,"-p",base,"-m","Reviewed task "+op.taskId],{author:local ? undefined : env.DECK_GIT_AUTHOR});
    check();
    await git(["update-ref","refs/heads/"+branch,created,"0".repeat(40)]);
    return {commit:created};
  }
  ensure(oid(commit) && await git(["rev-parse","refs/heads/"+branch])===commit &&
    await git(["rev-parse",commit+"^{tree}"])===review.tree &&
    await git(["show","-s","--format=%P",commit])===review.remote,"The reviewed commit changed.");
  if (action==="verify") {
    if (op.uncertain==="main") {
      ensure(base===commit,"Main does not match the reviewed commit. Inspect GitHub before continuing.");
      return {commit,main:true};
    }
    ensure(destination===commit,"Branch does not match. Inspect GitHub before continuing.");
    return {commit};
  }
  await verify();
  if (action==="push" || action==="main") {
    const direct=action==="main";
    const target=direct?"main":branch;
    ensure(direct ? op.confirmation==="push main" : !destination,"Review the destination again.");
    const write=await authorize(repo,"push",env);
    if (direct) {
      const policy=await write.api("/branches/main");
      ensure(policy.protected===false && policy.commit?.sha===base,"Main is protected or has moved. Use a pull request.");
    }
    ensure(await current(repo.branch,write)===base && (direct || !await current(branch,write)),
      "The remote tip moved. Refresh the review.");
    check();
    await git(["push",write.remote,commit+":refs/heads/"+target],write);
    ensure(await current(target,write)===commit,"Remote result uncertain. Check the destination.");
    return {commit,main:direct};
  }
  ensure(destination===commit && ["pr","checks","merge"].includes(action),"Check the published branch.");
  const access=await authorize(repo,action==="checks"?"checks":"pull",env);
  const api=access.api;
  const matches=pr=>pr.head?.sha===commit && pr.head.ref===branch && pr.head.repo?.id===repo.id &&
    pr.base?.ref===repo.branch && pr.base.repo?.id===repo.id && pr.base.sha===base;
  if (action==="pr") {
    const query="/pulls?state=open&head="+encodeURIComponent(repo.name.split("/")[0]+":"+branch);
    const existing=await api(query);
    check();
    ensure(await current(repo.branch)===base && await current(branch)===commit,"Remote changed before PR creation.");
    const pr=existing[0] ?? await api("/pulls","POST",{head:branch,base:repo.branch,title:"Reviewed task "+op.taskId});
    ensure(matches(pr) && Number.isSafeInteger(pr.number),"Pull request changed. Inspect GitHub.");
    return {commit,number:pr.number};
  }
  ensure(Number.isSafeInteger(op.number) && op.number>0,"Choose the reviewed pull request.");
  const path="/pulls/"+op.number;
  const pr=await api(path);
  ensure(matches(pr) && pr.state==="open","Pull request or base changed.");
  const runs=await api("/commits/"+commit+"/check-runs?per_page=100");
  const status=await api("/commits/"+commit+"/status");
  const checks=runs.check_runs.map(r=>String(r.name).slice(0,100)+" · "+(r.conclusion || r.status));
  checks.push("Merge status · "+pr.mergeable_state);
  if (status.total_count) checks.push("Commit status · "+status.state);
  const ready=pr.mergeable===true && pr.mergeable_state==="clean" && !pr.draft &&
    runs.total_count===runs.check_runs.length && runs.check_runs.every(r=>["success","neutral","skipped"].includes(r.conclusion)) &&
    (!status.total_count || status.state==="success");
  if (action==="checks") return {commit,checks,ready};
  ensure(ready && op.ready,"Required checks or reviews are pending. Refresh the pull request.");
  ensure(await current(repo.branch)===base && await current(branch)===commit,"Remote changed before merge.");
  check();
  const merged=await api(path+"/merge","PUT",{sha:commit,merge_method:"merge"});
  ensure(merged.merged && oid(merged.sha),"Merge blocked. Check GitHub policy.");
  return {commit,merged:merged.sha};
}
