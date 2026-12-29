import { mkdtemp, rm, lstat, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { observeCheckout, checkout, github, oid, taskGit, trustedGit } from "./resident-git.mjs";

const privatePath=/(^|\/)(\.git|\.codex|\.claude|\.ssh|\.aws|\.env[^/]*|\.npmrc|\.netrc|auth\.json|credentials[^/]*|secrets?[^/]*|id_(rsa|ed25519)[^/]*|[^/]+\.(?:key|pem|p12|pfx|sqlite|log))($|\/)/i;
const secret=/-----BEGIN .*PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|sk-|AKIA)[a-zA-Z0-9_-]{12,}|(?:secret|token|password|api[_-]?key)\s*[:=]\s*["']?[^\s"']{8,}/i;
export function ensure(ok,message) { if (!ok) throw Error(message); }

export async function sourceGit(op,options) {
  const {local,env=process.env,authorize=github}=options;
  if (!local) return checkout(op.repo,op.workspaceId,{...options,env,authorize,requireExisting:op.requireExisting});
  const origin=await trustedGit(local.folder,["config","--get","remote.origin.url"]);
  ensure(origin==="https://github.com/"+op.repo.name+".git" || origin==="git@github.com:"+op.repo.name+".git" ||
    (options.fixture && origin===options.remote),"Mac repository identity changed.");
  const admin=await trustedGit(local.folder,["rev-parse","--absolute-git-dir"]);
  ensure(await trustedGit(local.folder,["rev-parse","--show-toplevel"])===local.folder &&
    !/^(?:filter\.|include|url\.|credential\.|http\.|core\.(?:sshcommand|worktree|attributesfile))/im.test(
      await trustedGit(local.folder,["config","--name-only","--local","--list"])),"Review the Mac checkout configuration.");
  return {admin,folder:local.folder,root:local.folder};
}

export async function tip(task,repo,auth,ref,signal) {
  ensure(/^[\w][\w./-]*$/.test(ref) && !ref.includes(".."),"Invalid branch.");
  const out=await taskGit(task,["ls-remote","--heads",auth.remote,"refs/heads/"+ref],{...auth,signal});
  if (!out) return null;
  const [commit,branch]=out.split(/\s+/);
  ensure(oid(commit) && branch==="refs/heads/"+ref,"Invalid remote tip.");
  return commit;
}
async function fetchTip(task,repo,auth,ref,signal) {
  const commit=await tip(task,repo,auth,ref,signal);
  ensure(commit,"Branch unavailable.");
  await taskGit(task,["fetch","--no-write-fetch-head","--no-tags",auth.remote,"refs/heads/"+ref],{...auth,signal});
  ensure(await taskGit(task,["rev-parse",commit+"^{commit}"])===commit,"Fetch failed.");
  return commit;
}

// Build a review tree without touching the source index. The temporary
// branch has one published parent. Unpublished history never rides along.
export async function inspectChanges(task,op,auth,signal) {
  const git=(args,opts)=>taskGit(task,args,{...opts,signal});
  const remote=await fetchTip(task,op.repo,auth,op.repo.branch,signal);
  const head=await git(["rev-parse","HEAD"]);
  const base=await git(["merge-base",remote,head]);
  const branch=await git(["symbolic-ref","--short","HEAD"]);
  const commits=(await git(["rev-list",base+".."+head])).split("\n").filter(Boolean);
  ensure(commits.length<=100,"Review the large commit range manually.");
  const scratch=await mkdtemp(path.join(tmpdir(),"deck-review-"));
  const index=path.join(scratch,"index");
  try {
    await git(["read-tree",base],{index});
    const files=[...new Set((await git(["ls-files","--modified","--deleted","--others","--exclude-standard","-z"],{index})).split("\0").filter(Boolean))].sort();
    ensure(files.length<=300,"Narrow the change before transferring.");
    for (const file of files) {
      ensure(!privatePath.test(file) && !Array.from(file).some(c=>c.charCodeAt(0)<32) && file.length<512 && !file.split("/").includes(".."),
        "Private or unsupported paths detected. Review locally or use the published revision.");
      const full=path.join(task.folder,file);
      const stat=await lstat(full).catch(e=>{if(e.code!=="ENOENT") throw e;});
      if (stat) {
        ensure(stat.isFile() && stat.nlink===1 && stat.size<=1024*1024,"Review binary, linked or large files locally.");
        const text=await readFile(full,"utf8");
        ensure(!text.includes("\0") && !secret.test(text),"Potential secret detected. Review locally.");
      }
    }
    if (files.length) await git(["--literal-pathspecs","add","-A","--",...files],{index});
    const tree=await git(["write-tree"],{index});
    const changed=(await git(["diff","--no-renames","--name-only","-z",base,tree])).split("\0").filter(Boolean);
    ensure(changed.every(f=>files.includes(f)),"Unexpected changes. Review again.");
    const diff=await git(["diff","--no-ext-diff","--no-textconv",base,tree]);
    ensure(!secret.test(diff) && !diff.includes("Binary files") && !/^new file mode 1[26]/m.test(diff),"Review sensitive or linked changes locally.");
    return {base,head,remote,branch,tree,files:changed,commits,diff};
  } finally { await rm(scratch,{force:true,recursive:true}); }
}

// Git can restore an unstaged deletion during a fast-forward. Check both
// layers separately so a staged edit undone in the worktree is protected too.
async function checkIncoming(git,folder,head,commit) {
  const diff=(...args)=>git(["diff","--no-ext-diff","--no-textconv","--no-renames","--name-only","-z",...args,"--"]);
  const paths=out=>out.split("\0").filter(Boolean);
  const incoming=new Set(paths(await diff(head,commit)));
  const conflict="Incoming changes overlap local files. Review conflicts on the Mac.";
  for (const files of [await diff("--cached",head),await diff()])
    ensure(!paths(files).some(file=>incoming.has(file)),conflict);

  // Check additions directly, including ignored files and directories. Avoid
  // enumerating unrelated ignored trees such as node_modules.
  for (const file of paths(await diff("--diff-filter=A",head,commit))) {
    let parent=folder;
    const destination=path.join(folder,file);
    for (const part of file.split("/")) {
      parent=path.join(parent,part);
      const stat=await lstat(parent).catch(error=>{
        if (error.code!=="ENOENT") throw error;
      });
      if (!stat) break;
      ensure(parent!==destination && stat.isDirectory(),conflict);
    }
  }
}

export async function runHandoff(op,options={}) {
  const {authorize=github,env=process.env,local,signal,check=()=>{}}=options;
  const {repo,stage}=op;
  const auth=await authorize(repo,"read",env);
  check();
  if (stage==="prepare" && !local) {
    const task=await checkout(repo,op.id,{...options,ref:op.ref,commit:op.commit});
    ensure(!op.commit || task.base===op.commit,"Wrong destination.");
    check();
    return {commit:task.base,checkout:await observeCheckout(task,signal)};
  }
  const task=await sourceGit(op,options);
  const git=(args,opts)=>taskGit(task,args,{...opts,signal});
  if (stage==="inspect") {
    const review=await inspectChanges(task,op,auth,signal);
    if (!op.delivery) delete review.diff;
    else ensure(review.diff.length<=120000,"Diff exceeds the review limit. Narrow the change.");
    return {...review,checkout:await observeCheckout(task,signal)};
  }
  if (stage==="prepare") {
    const commit=await fetchTip(task,repo,auth,op.ref,signal);
    ensure(!op.commit || commit===op.commit,"Published revision moved. Refresh the review.");
    const head=await git(["rev-parse","HEAD"]);
    ensure(!(await git(["ls-files","--unmerged","-z"])),"Resolve unfinished conflicts on the Mac.");
    if (head!==commit) {
      const branch=await git(["rev-parse","--symbolic-full-name","HEAD"]);
      ensure(local.files==="write" && branch.startsWith("refs/heads/") &&
        (await git(["merge-base",head,commit]))===head,"Mac cannot fast-forward. Keep its changes and review conflicts.");
      await checkIncoming(git,task.folder,head,commit);
      ensure(await git(["rev-parse","--symbolic-full-name","HEAD"])===branch && await git(["rev-parse","HEAD"])===head,
        "Mac branch changed during review. Retry the handoff.");
      check();
      await git(["merge","--ff-only","--no-autostash","--no-overwrite-ignore",commit]);
    }
    ensure((await git(["rev-parse","HEAD"]))===commit,"Mac revision mismatch.");
    return {commit,checkout:await observeCheckout(task,signal)};
  }
  ensure(["publish","recover"].includes(stage) && op.branch==="deck/transfer-"+op.id,"Invalid handoff operation.");
  const existing=await tip(task,repo,auth,op.branch,signal);
  if (stage==="recover") {
    ensure(existing,"No published branch found. Review the source before retrying.");
    const commit=await fetchTip(task,repo,auth,op.branch,signal);
    const tree=await git(["rev-parse",commit+"^{tree}"]);
    ensure(tree===op.review.tree && await git(["show","-s","--format=%P",commit])===op.review.base,"Review unexpected branch.");
    return {commit,tree};
  }
  ensure(!existing,"Transfer branch already exists. Check before retrying.");
  const review=await inspectChanges(task,op,auth,signal);
  ensure(["head","tree","base","remote","branch"].every(k=>review[k]===op.review[k]),"Source changed. Review again.");
  const commit=await git(["commit-tree",review.tree,"-p",review.base,"-m","Reviewed Agent Deck handoff "+op.id],{author:local ? undefined : env.DECK_GIT_AUTHOR});
  const write=await authorize(repo,"push",env);
  check();
  ensure(!await tip(task,repo,write,op.branch,signal),"Transfer branch changed.");
  await git(["push",write.remote,commit+":refs/heads/"+op.branch],write);
  return {commit,tree:review.tree};
}
