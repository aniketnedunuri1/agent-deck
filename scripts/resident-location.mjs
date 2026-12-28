import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { redactSecrets } from "./resident-codex.mjs";
import { origin } from "./resident-delivery.mjs";
import { git, idleCheckout, repository, validateWorktree } from "./resident-worktree.mjs";

const commit=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const safeRepo=value=>typeof value==="string" && /^[\w-]+\/[\w.-]+$/.test(value) &&
  !/\/\.+$/.test(value) && redactSecrets(value)===value;
const safeBranch=value=>typeof value==="string" && /^[\w][\w./-]*$/.test(value) &&
  !value.includes("..") && redactSecrets(value)===value;

// Compare the verified task HEAD with its recorded *local* source. The
// operator may have switched the project checkout to another branch.
export function localLocation(db,root,taskId,project) {
  const row=db.prepare(`SELECT w.path,w.base,b.taskBranch,b.cleaning,s.branch,s.pending
    FROM tasks t LEFT JOIN resident_worktrees w ON w.taskId=t.id
    LEFT JOIN resident_branches b ON b.taskId=t.id
    LEFT JOIN resident_worktree_sync s ON s.taskId=t.id
    WHERE t.id=? AND t.project=?`).get(taskId,project);
  if (!row || row.cleaning || row.pending || (row.taskBranch && (!row.path || !row.branch || !safeBranch(row.taskBranch)))) return null;
  try {
    const checkout=repository(project);
    if (!idleCheckout(checkout.admin)) return null;
    const checkoutBranch=checkout.branch?.startsWith("refs/heads/") ? checkout.branch.slice(11) : null;
    const ref=row.branch || checkout.branch;
    if (ref!=="HEAD" && !ref?.startsWith("refs/heads/")) return null;
    const branch=ref==="HEAD" ? null : ref.slice(11);
    if ((branch && !safeBranch(branch)) || (checkoutBranch && !safeBranch(checkoutBranch))) return null;
    const path=row.path ? validateWorktree(db,taskId,project,root) : project;
    const source=ref===checkout.branch ? checkout.head : git(project,["rev-parse","--verify",ref+"^{commit}"]);
    const base=row.base ?? source;
    if (!commit.test(base) || !commit.test(source)) return null;
    const [ahead,behind]=base===source ? [0,0] : git(project,["rev-list","--left-right","--count",base+"..."+source])
      .split(/\s+/).map(Number);
    if (![ahead,behind].every(Number.isSafeInteger)) return null;
    let repo=null;
    try {
      const name=origin(project);
      if (safeRepo(name)) repo=name;
    } catch { /* Local status works without a matching GitHub origin. */ }
    return {branch,source,base,taskBranch:row.taskBranch,repo,checkoutBranch,path,ahead,behind,
      kind:row.taskBranch ? "managed" : row.path ? "detached" : "checkout"};
  } catch { return null; }
}

const execute=promisify(execFile);
async function github(args) {
  const fallback=process.platform==="darwin" ? ["/usr/local/bin","/opt/homebrew/bin"] : [];
  const PATH=[process.env.PATH,...fallback].filter(Boolean).join(":");
  const {stdout}=await execute("gh",args,{timeout:10000,killSignal:"SIGKILL",maxBuffer:2_000_000,
    env:{HOME:process.env.HOME,PATH,GH_PROMPT_DISABLED:"1",GIT_TERMINAL_PROMPT:"0"}});
  return stdout;
}

// Only the caller's explicit GitHub check uses the network. A similarly
// named fork branch cannot establish a link to this project's worktree.
export async function lookupPull(repo,branch,run=github) {
  if (!safeRepo(repo) || !safeBranch(branch)) throw Error("Choose a GitHub repository and branch.");
  const head=encodeURIComponent(repo.split("/")[0]+":"+branch);
  let rows;
  try {
    rows=JSON.parse(await run(["api","--hostname","github.com","repos/"+repo+"/pulls?state=open&head="+head]));
  } catch {
    throw Error("Could not check GitHub. Check the worker’s GitHub CLI login and connection.");
  }
  if (!Array.isArray(rows) || rows.some(row=>typeof row?.head?.ref!=="string" || !safeRepo(row.base?.repo?.full_name) ||
      !safeRepo(row.head.repo?.full_name) || !["open","closed"].includes(row.state) || !Number.isSafeInteger(row.number) || row.number<=0 ||
      typeof row.head.sha!=="string" || !/^[a-f0-9]{40}$/.test(row.head.sha))) throw Error("Unexpected pull request response from GitHub.");
  const matches=rows.filter(row=>row.state==="open" && !row.merged && row.head.ref===branch &&
    row.base.repo.full_name.toLowerCase()===repo.toLowerCase() && row.head.repo.full_name.toLowerCase()===repo.toLowerCase());
  if (matches.length>1) throw Error("Multiple open pull requests use this branch.");
  return matches.length ? {number:matches[0].number,head:matches[0].head.sha} : null;
}
