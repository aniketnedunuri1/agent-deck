import { randomUUID } from "node:crypto";
import { execFile, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import { lstatSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { git, repository, repositoryIdentity, validateWorktree, cleanForSync, syncWorktree, visibleIndex, idleCheckout } from "./resident-worktree.mjs";
import { redactSecrets } from "./resident-codex.mjs";

function requireState(value,message="Workspace changed. Review the current task again.") {
  if (!value) throw Error(message);
}

// Build the exact tree separately from both real indexes. Restore the one
// deliberately omitted config entry from the base. Reject hidden changes.
export function capture(dir,base) {
  requireState(visibleIndex(dir),"Hidden or conflicted index entries require manual review.");
  const temp=mkdtempSync(path.join(path.dirname(dir),".capture-"));
  try {
    const index=path.join(temp,"index");
    git(dir,["read-tree",base],index);
    const config=".codex/config.toml";
    if (git(dir,["ls-files","-v","--",config]).startsWith("S ")) {
      requireState(!lstatSync(path.join(dir,config),{throwIfNoEntry:false}));
      git(dir,["update-index","--skip-worktree",config],index);
    }
    git(dir,["add","-A","--","."],index);
    const tree=git(dir,["write-tree"],index);
    const args=["--no-renames","--ignore-submodules=none",base,tree];
    const diff=git(dir,["diff","--no-color","--no-ext-diff","--no-textconv","--full-index","--src-prefix=a/","--dst-prefix=b/",...args],undefined,null);
    const names=git(dir,["diff","--name-only","-z",...args]).split("\0").filter(Boolean);
    requireState(diff.length<=48000 && !/[\ufffd\p{Cf}\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(diff) && redactSecrets(diff)===diff &&
      !/^(Binary files |(?:new file mode|deleted file mode|old mode|new mode) (?:120000|160000)|index .* (?:120000|160000)$)/m.test(diff) &&
      names.every(n=>!/[\ufffd\p{Cc}\p{Cf}]/u.test(n) && !/(^|\/)(\.env|\.git(?:hub\/|modules|attributes|\/)|\.(?:agents|codex|ssh|aws|config|claude)\/|\.npmrc|\.netrc|id_(?:rsa|ed25519|ecdsa|dsa)|config\.toml|auth\.json)|secret|credential|\.(pem|key|p12|pfx)$/i.test(n)),
      "Large, binary, sensitive or linked changes require manual review outside Agent Deck.");
    // Prove the displayed patch represents the entire tree, even with
    // repository diff attributes or unusual Git configuration.
    if (names.length) {
      git(dir,["read-tree",base],index);
      git(dir,["apply","--cached","--whitespace=nowarn","-"],index,diff);
      requireState(git(dir,["write-tree"],index)===tree);
    }
    const deleted=git(dir,["diff","--name-only","--diff-filter=D","-z",...args]).split("\0").filter(Boolean);
    return {tree,diff,names,deleted};
  } finally { rmSync(temp,{recursive:true,force:true}); }
}

export function origin(dir) {
  requireState(!/^(url\.|http\.|credential\.|remote\.origin\.(?:proxy|mirror|receivepack|uploadpack)|protocol\.|push\.|fetch\.prune|core\.askpass|include(?:if)?\.)/im.test(
    git(dir,["config","--name-only","--list"])),"Unsupported repository network overrides.");
  const url=git(dir,["remote","get-url","--all","origin"]);
  requireState(url===git(dir,["remote","get-url","--push","--all","origin"]));
  const repo=/^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(url)?.[1];
  requireState(repo && !repo.split("/").some(p=>/^\.+$/.test(p)),"Choose one matching GitHub origin.");
  return repo;
}

function networkOptions(dir) {
  return {cwd:dir,encoding:"utf8",timeout:12000,killSignal:"SIGKILL",
    env:{PATH:process.env.PATH,HOME:process.env.HOME,GH_PROMPT_DISABLED:"1",GIT_TERMINAL_PROMPT:"0",
      GIT_ALLOW_PROTOCOL:"https",GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:"/dev/null",GIT_NO_REPLACE_OBJECTS:"1",GIT_NO_LAZY_FETCH:"1"}};
}

const networkFlags=["-c","core.hooksPath=/dev/null","-c","credential.helper=","-c","credential.helper=!gh auth git-credential",
  "-c","core.fsmonitor=false","-c","http.followRedirects=false","-c","maintenance.auto=false"];

function remote(dir,program,args) {
  const {status,stdout}=spawnSync(program,args,networkOptions(dir));
  requireState(status===0,"Remote operation failed or uncertain. Check GitHub before retrying.");
  return stdout.trim();
}

// Keep the worker responsive to lease renewals and cancellation during GitHub I/O.
const execute=promisify(execFile);
async function workerRemote(dir,program,args) {
  try {
    return (await execute(program,args,networkOptions(dir))).stdout.trim();
  } catch {
    // Never include CLI diagnostics, credentials or the remote response in task state.
    throw Error("Remote operation failed or uncertain. Check GitHub before retrying.");
  }
}

export function prTarget(project) {
  const source=repository(project);
  const branch=source.branch?.match(/^refs\/heads\/([\w.][\w./-]*)$/)?.[1];
  requireState(branch && !/^(?:main|master|trunk|develop|development|production|prod|staging|release|stable|deck\/task-.*)$/i.test(branch)
    && /^[a-f0-9]{40}$/.test(source.head) && idleCheckout(source.admin),
    "Select a checked-out feature branch for this pull request.");
  return {repo:origin(project),branch,base:source.head};
}

// This permission is for a single tested child commit on an existing head.
// Never move a local ref or index. Even an uncertain push leaves the task editable.
export async function updateExistingPR(db,root,{taskId,project,repo,branch,base,number},recheck,run=workerRemote) {
  requireState(Number.isSafeInteger(number) && number>0,"Invalid pull request number.");
  const ref="refs/heads/"+branch;
  const lookup=db.prepare(`SELECT w.*,b.*,s.branch,s.pending FROM resident_worktrees w
    JOIN resident_branches b USING(taskId) JOIN resident_worktree_sync s USING(taskId)
    WHERE w.taskId=? AND w.project=?`);
  function verified() {
    const row=lookup.get(taskId,project);
    requireState(row && row.state==="completed" && !row.pending && !row.delivery && !row.cleaning &&
      !row.review && row.base===base && row.branch===ref && /^deck\/task-[0-9a-f-]{36}$/.test(row.taskBranch),
      "This task needs a completed managed worktree on the approved branch.");
    const current=prTarget(project);
    requireState(current.repo===repo && current.branch===branch && current.base===base,
      "The approved repository, branch or commit changed.");
    const dir=validateWorktree(db,taskId,project,root);
    requireState(!git(dir,["diff","--cached","--name-only"]),"Unstage local index edits first.");
    const {tree,diff,deleted}=capture(dir,base);
    requireState(diff,"No changes to publish.");
    requireState(!deleted.length,"File deletions require separate review.");
    requireState(tree===row.tested,"Run passing native tests on these exact changes first.");
    requireState(!git(dir,["diff","--check",base,tree]),"Fix whitespace problems first.");
    recheck();
    return {dir,tree};
  }
  async function readPull(sha) {
    const output=await run(project,"gh",["api","--hostname","github.com","repos/"+repo+"/pulls/"+number]);
    let pull;
    try { pull=JSON.parse(output); } catch { throw Error("GitHub did not return pull request details."); }
    const target=pull?.base,source=pull?.head;
    requireState(pull?.state==="open" && pull.number===number && pull.draft===false && pull.merged===false &&
      target?.repo?.full_name===repo && source?.repo?.full_name===repo &&
      target.repo.default_branch && target.repo.default_branch!==branch && target.ref && target.ref!==branch &&
      source.ref===branch && source.sha===sha && /^[a-f0-9]{40}$/.test(target.sha),
      "The open pull request must match the approved repository, feature branch and commit.");
    return target;
  }
  const {dir,tree}=verified();
  const target=await readPull(base);
  const current=verified();
  requireState(dir===current.dir && tree===current.tree);
  const head=git(dir,["-c","user.name=Agent Deck","-c","user.email=agent-deck@localhost",
    "commit-tree",tree,"-p",base,"-m","Update PR #"+number+" from Agent Deck task "+taskId]);
  requireState(git(dir,["rev-list","--parents","-n","1",head])===head+" "+base &&
    git(dir,["rev-parse",head+"^{tree}"])===tree);
  recheck();
  try {
    // Pin the remote's previous SHA as well as the new commit's only parent.
    // The lease rejects concurrent changes *and* a missing branch.
    await run(project,"git",[...networkFlags,"push","--no-follow-tags","--recurse-submodules=no",
      "--force-with-lease="+ref+":"+base,"https://github.com/"+repo+".git",head+":"+ref]);
    recheck();
    const after=await readPull(head);
    requireState(after.ref===target.ref && after.sha===target.sha);
  } catch {
    throw Error("PR update uncertain. Inspect PR #"+number+" for "+head+" before retrying.");
  }
  return {head};
}

function clean(row) {
  const dir=row.path;
  requireState(cleanForSync(dir,row.base),
    "Preserve or remove all local changes and ignored files before cleanup.");
}

function preserved(row) {
  const delivery=JSON.parse(row.delivery);
  requireState((delivery?.merged===true && delivery.head===row.base && /^[a-f0-9]{40}$/.test(delivery.mergeSha)) ||
    !git(row.project,["rev-list","-1",row.branch+".."+row.base]),
    "Task has unmerged or unpushed commits. Preserve them before closing.");
}

function cleanup(db,row) {
  const {project,taskId,taskBranch,base}=row;
  const ref="refs/heads/"+taskBranch;
  requireState(row.identity===repositoryIdentity(project) && /^deck\/task-[0-9a-f-]{36}$/.test(taskBranch));
  preserved(row);
  const current=git(project,["for-each-ref","--format=%(refname) %(objectname) %(symref)",ref]);
  requireState(!current || current===ref+" "+base);
  if (lstatSync(row.path,{throwIfNoEntry:false})) {
    clean(row);
    // Never let Git discard ignored dependency files during worktree removal.
    const modules=path.join(row.path,"node_modules");
    if (lstatSync(modules,{throwIfNoEntry:false}) && !git(row.path,["ls-tree",base,"--","node_modules"])) {
      const saved=mkdtempSync(path.join(path.dirname(row.path),"retained-"+taskId+"-"));
      renameSync(modules,path.join(saved,"node_modules"));
    }
    requireState(!git(row.path,["status","--porcelain","--ignored","-uall"]));
    git(project,["worktree","remove","--",row.path]);
  }
  requireState(!lstatSync(row.admin,{throwIfNoEntry:false}) &&
    !git(project,["worktree","list","--porcelain"]).includes("branch "+ref));
  if (current) git(project,["update-ref","--no-deref","-d",ref,base]);
  db.prepare("DELETE FROM resident_worktree_sync WHERE taskId=?").run(taskId);
  db.prepare("DELETE FROM resident_worktrees WHERE taskId=?").run(taskId);
  db.prepare("DELETE FROM resident_branches WHERE taskId=?").run(taskId);
  db.prepare("UPDATE native_sessions SET state='blocked',revision=revision+1 WHERE taskId=?").run(taskId);
}

// Review and confirmation use the same computation. Only the server selects
// refs, paths and patch bytes. Decisions cannot be reused for another step.
export function workspaceAction(db,root,body,now,run=remote,reserved,recheck=()=>{}) {
  const {taskId,project,step,decision}=body;
  requireState(["apply","sync","prepare","push","pull","merge","close"].includes(step));
  const row=db.prepare(`SELECT w.*,b.*,s.branch,s.pending FROM resident_worktrees w
    JOIN resident_branches b USING(taskId) JOIN resident_worktree_sync s USING(taskId)
    WHERE w.taskId=? AND w.project=?`).get(taskId,project);
  requireState(row && !row.pending && row.identity===repositoryIdentity(project) &&
    /^deck\/task-[0-9a-f-]{36}$/.test(row.taskBranch) && row.branch.startsWith("refs/heads/"));
  const {path:dir,base,taskBranch}=row;
  const delivery=JSON.parse(row.delivery);
  const target=row.branch.slice(11);
  const ref="refs/heads/"+taskBranch;
  const missing=row.cleaning && !lstatSync(dir,{throwIfNoEntry:false});
  if (!missing) validateWorktree(db,taskId,project,root);
  const source=repository(project);
  const review={step,project,branch:taskBranch,target,base,checkout:source.head,sourceBranch:source.branch,
    grant:body.grant,control:body.controlRevision,request:body.request,delivery};
  if (step==="close") {
    if (!missing) clean(row);
    preserved(row);
  } else {
    requireState(!row.cleaning);
    if (step==="apply" || step==="prepare") {
      requireState(!delivery);
      const {tree,diff,names,deleted}=capture(dir,base);
      requireState(diff,"No changes to review.");
      Object.assign(review,{tree,diff,deleted});
      if (step==="apply") {
        review.edits=git(project,["status","--porcelain","-uall"]);
        requireState(redactSecrets(review.edits)===review.edits && review.edits.length<10000);
        requireState(source.head===base,"Checkout HEAD differs from the task base. Resolve before applying.");
        requireState(idleCheckout(source.admin),"Finish the current Git operation before applying changes.");
        // --index alone can accept staged edits or restore a missing file.
        // Reject any overlap, including hidden entries and ignored additions.
        try {
          const paths=["--",...names.map(n=>":(literal)"+n)];
          requireState(visibleIndex(project) &&
            !git(project,["status","--porcelain","-uall","--ignored",...paths]) &&
            !git(project,["diff","--cached","--name-only",base,...paths]));
          git(project,["apply","--check","--whitespace=nowarn","-"],undefined,diff);
        }
        catch { throw Error("The patch conflicts with checkout edits or the index. Resolve before applying."); }
      } else {
        requireState(row.tested===tree && row.state==="completed","Run passing native tests on these exact changes first.");
        requireState(!git(dir,["diff","--cached","--name-only"]),"Unstage local index edits before preparing.");
        requireState(!git(dir,["diff","--check",base,tree]),"Fix whitespace problems first.");
      }
    }
    if (step!=="apply") {
      review.repo=origin(project);
      requireState(!delivery || delivery.repo===review.repo);
      requireState(/^[\w.-][\w./-]*$/.test(target) && !target.startsWith("-"));
      if (step==="sync") requireState(!delivery && cleanForSync(dir,base),"Sync requires a clean, unprepared task.");
      else if (step!=="prepare") {
        requireState(delivery && delivery.head===base && !delivery.merged && cleanForSync(dir,base) &&
          git(dir,["rev-list","--parents","-n","1",base])===base+" "+delivery.parent &&
          git(dir,["rev-parse",base+"^{tree}"])===row.tested);
        requireState(step==="push" ? !delivery.pushed : step==="pull" ? delivery.pushed && !delivery.number :
          step==="merge" && delivery.number,"Review the previous delivery step first.");
        const {tree,diff,deleted}=capture(dir,delivery.parent);
        requireState(tree===row.tested && diff,"Prepared changes no longer match the tested tree.");
        Object.assign(review,{tree,diff,deleted});
      }
    }
  }
  if (!decision) {
    const saved={id:randomUUID(),expires:now+180000,review};
    db.prepare("UPDATE resident_branches SET review=? WHERE taskId=?").run(JSON.stringify(saved),taskId);
    return taskId;
  }
  const saved=JSON.parse(reserved ?? row.review);
  requireState(saved && saved.id===decision && saved.expires>now && JSON.stringify(saved.review)===JSON.stringify(review));
  db.prepare("UPDATE resident_branches SET review=NULL WHERE taskId=?").run(taskId);
  recheck();
  const repo=review.repo;
  const url="https://github.com/"+repo+".git";
  // Remote reads can outlive a control lease. Check the same project,
  // origin, local branch and operator again before each external operation.
  function checkedRun(program,args) {
    requireState(validateWorktree(db,taskId,project,root)===dir && origin(project)===repo &&
      cleanForSync(dir,base));
    recheck();
    return run(project,program,args);
  }
  function api(suffix,...args) {
    const output=checkedRun("gh",["api","--hostname","github.com","repos/"+repo+suffix,...args]);
    try { return JSON.parse(output); }
    catch { throw Error("Unrecognized GitHub response. Inspect GitHub before retrying."); }
  }
  const network=(...args)=>checkedRun("git",[...networkFlags,...args]);
  const remoteHead=branch=>network("ls-remote","--heads",url,branch);
  function checkBase() {
    requireState(remoteHead(row.branch)===delivery.parent+"\t"+row.branch,
      "Remote base changed or contains different history. Review the prepared commit locally.");
  }
  const save=data=>db.prepare("UPDATE resident_branches SET delivery=? WHERE taskId=?").run(JSON.stringify(data),taskId);
  if (step==="apply") {
    git(project,["apply","--whitespace=nowarn","-"],undefined,review.diff);
  } else if (step==="close") {
    db.prepare("UPDATE resident_branches SET cleaning=1 WHERE taskId=?").run(taskId);
  } else if (step==="sync") {
    const temporary="refs/deck/bases/"+randomUUID();
    network("fetch","--no-tags","--no-prune","--no-write-fetch-head","--no-recurse-submodules",url,row.branch+":"+temporary);
    const head=git(project,["rev-parse","--verify",temporary+"^{commit}"]);
    git(project,["update-ref","--no-deref","-d",temporary,head]);
    recheck();
    requireState(!git(project,["rev-list","-1",head+".."+base]),"Remote base diverged. Resolve manually.");
    requireState(syncWorktree(db,row,project,path.dirname(dir),{...source,branch:row.branch,head},()=>{})===head);
  } else if (step==="prepare") {
    const title="Agent Deck task "+taskId;
    const head=git(dir,["-c","user.name=Agent Deck","-c","user.email=agent-deck@localhost","commit-tree",review.tree,"-p",base,"-m",title]);
    git(dir,["update-ref","--no-deref",ref,head,base]);
    // Carry over index flags on unchanged paths, including the isolated config.
    git(dir,["read-tree","-m",base,head]);
    db.prepare("UPDATE resident_worktrees SET base=? WHERE taskId=?").run(head,taskId);
    save({repo,head,title,parent:base});
  } else if (step==="push") {
    checkBase();
    requireState(remoteHead(ref)==="","Remote task branch already exists. Inspect GitHub before retrying.");
    network("push","--no-follow-tags","--recurse-submodules=no","--force-with-lease="+ref+":",url,base+":"+ref);
    save({...delivery,pushed:true});
  } else {
    checkBase();
    requireState(remoteHead(ref)===base+"\t"+ref);
    const pull=step==="pull" ? api("/pulls","-X","POST","-f","head="+taskBranch,"-f","base="+target,"-f","title="+delivery.title)
      : api("/pulls/"+delivery.number);
    requireState(Number.isSafeInteger(pull.number) && pull.number>0 && pull.base.sha===delivery.parent &&
      pull.base.ref===target && pull.head.ref===taskBranch &&
      pull.head.sha===base && pull.head.repo.full_name===repo && pull.base.repo.full_name===repo);
    if (step==="pull") {
      requireState(pull.state==="open" && !pull.merged);
      save({...delivery,number:pull.number});
    } else {
      requireState(pull.number===delivery.number && pull.draft===false && pull.state==="open" && pull.merged===false);
      const result=api("/pulls/"+pull.number+"/merge","-X","PUT","-f","sha="+base,"-f","merge_method=merge");
      // GitHub pins the PR head but cannot atomically pin its base. Never
      // remove the local branch without verifying both actual parents.
      const uncertain="Merge could not be verified. Local work retained. Inspect GitHub before retrying.";
      requireState(result?.merged===true && /^[a-f0-9]{40}$/.test(result.sha),uncertain);
      const commit=api("/commits/"+result.sha);
      requireState(commit?.sha===result.sha && commit.parents?.length===2 &&
        commit.parents[0]?.sha===delivery.parent && commit.parents[1]?.sha===base,uncertain);
      save({...delivery,merged:true,mergeSha:result.sha});
      db.prepare("UPDATE resident_branches SET cleaning=1 WHERE taskId=?").run(taskId);
    }
  }
  return taskId;
}

// Separate transaction after durable intent. A crash after removal can resume
// by deleting only the original ref at the expected object ID.
export function finishCleanup(db,id,root) {
  const row=db.prepare(`SELECT w.*,b.*,s.branch FROM resident_worktrees w JOIN resident_branches b USING(taskId)
    JOIN resident_worktree_sync s USING(taskId) WHERE taskId=? AND cleaning=1`).get(id);
  if (!row) return;
  if (lstatSync(row.path,{throwIfNoEntry:false})) validateWorktree(db,id,row.project,root);
  cleanup(db,row);
}
