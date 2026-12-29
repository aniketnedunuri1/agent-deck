import { permitted, publicationAllowed } from "./resident-publish.mjs";
import { randomUUID } from "node:crypto";
import { binding, enabled, leaseMs, preference } from "./resident-hosts.mjs";
import { repositoryFor } from "./resident-repositories.mjs";

export function installTransfers(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS transfers(
    taskId TEXT PRIMARY KEY,projectId TEXT NOT NULL,active INTEGER NOT NULL,data TEXT NOT NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS transfer_lock ON transfers(projectId) WHERE active=1;
    CREATE TABLE IF NOT EXISTS checkout_observations(taskId TEXT PRIMARY KEY,revision INTEGER,branch TEXT,head TEXT,changed INTEGER,checkedAt INTEGER);
    CREATE TABLE IF NOT EXISTS task_checkouts(taskId TEXT PRIMARY KEY,workspaceId TEXT NOT NULL,commitId TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS publish_events(id TEXT,taskId TEXT,atMs INTEGER,actor TEXT,worker TEXT,decision TEXT,
      repository INTEGER,destination TEXT,commitId TEXT,result TEXT);
    CREATE TABLE IF NOT EXISTS transfer_events(id TEXT,taskId TEXT,atMs INTEGER,actor TEXT,device TEXT,stage TEXT,commitId TEXT);`);
}
const ensure=(ok,msg)=>{if (!ok) throw Error(msg);};
const hash=v=>typeof v==="string" && /^[a-f0-9]{40}$/.test(v);
export function operation(db,id) {
  const row=db.prepare("SELECT data FROM transfers WHERE taskId=?").get(id);
  return row && JSON.parse(row.data);
}
export function workspaceId(db,id) {
  return db.prepare("SELECT workspaceId FROM task_checkouts WHERE taskId=?").get(id)?.workspaceId ?? id;
}
// Accept metadata only from a matched worker attempt. The route revision
// invalidates the old host's observation on every move, including returns.
export function recordCheckout(db,id,value,now) {
  const route=binding(db,id);
  if (!route || !value) return;
  const {branch,head,changed}=value;
  if (!hash(head) || !Number.isSafeInteger(changed) || changed<0 ||
      typeof branch!=="string" || !/^[^\s\p{C}]{1,255}$/u.test(branch)) return;
  if (route.execution==="cloud" && branch!=="deck/task-"+workspaceId(db,id)) return;
  if (route.execution==="cloud") db.prepare("INSERT OR IGNORE INTO task_checkouts VALUES(?,?,?)").run(id,id,head);
  db.prepare("INSERT OR REPLACE INTO checkout_observations VALUES(?,?,?,?,?,?)")
    .run(id,route.routeRevision,branch,head,changed,now);
}
export function checkoutView(db,task) {
  return db.prepare("SELECT branch,head,changed,checkedAt FROM checkout_observations WHERE taskId=? AND revision=?")
    .get(task.id,task.routeRevision);
}
// Only authenticated chat sends can start a sequence. Worker replies provide
// results, never the next action. Stop on errors or indeterminate outcomes.
export function chatDelivery(db,body,now,turnId) {
  const {prompt,taskId,project}=body;
  const repo=repositoryFor(db,project);
  ensure(repo && binding(db,taskId)?.execution==="cloud" && body.execution==="cloud",
    "Use an existing Cloud chat with a connected repository.");
  publicationAllowed(repo,prompt==="/git push main" ? "main" : "preview");
  const current=operation(db,taskId);
  const resume=current?.delivery && !["done","cancelled"].includes(current.stage);
  let op;
  if (resume) {
    ensure(current.repo.id===repo.id && current.source.routeRevision===body.routeRevision &&
      !current.claim && !current.chat,"Wait for the current delivery or use Deliver changes.");
    ensure((current.stage==="opened" && prompt==="/git merge") ||
      (current.stage==="pushed" && prompt==="/git pr"),"Use Deliver changes to finish the current review.");
    op=current;
    op.error=undefined;
    op.ready=false;
    op.action=op.stage==="opened" ? "checks" : "pr";
    op.stage="deliver";
  } else {
    ensure(["/git push main","/git push branch","/git pr","/git pr merge"].includes(prompt),
      "Use /git push main, /git push branch, /git pr, or /git pr merge. Use /git merge for this task’s open PR.");
    changeTransfer(db,{...body,decision:"previewDelivery"},now);
    op=operation(db,taskId);
  }
  op.chat={turnId,prompt};
  put(db,op,process.env.DECK_LOGIN || "operator");
}

function advanceChat(op) {
  const {prompt}=op.chat;
  if (op.error || op.stage==="done") return;
  if (op.stage==="review" && !op.review.files.length) {
    op.stage="cancelled";
    delete op.review.diff;
    return;
  }
  const merge=prompt==="/git pr merge" || prompt==="/git merge";
  const next={review:"commit",committed:prompt==="/git push main"?"main":"push",
    pushed:prompt==="/git push branch"?undefined:"pr",
    opened:merge ? (op.action==="pr" ? "checks" : op.ready ? "merge" : undefined) : undefined};
  const action=next[op.stage];
  if (!action) return;
  publicationAllowed(op.repo,action);
  if (action==="main") op.confirmation="push main";
  op.action=action;
  op.stage="deliver";
}

function put(db,op,actor) {
  if (op.chat && !["inspect","deliver"].includes(op.stage)) {
    const url="https://github.com/"+op.repo.name;
    const result=op.error ? op.error+" Open Deliver changes to review the result." :
      op.stage==="done" ? (op.main ? "Pushed to main. " : "Merged PR #"+op.number+" into "+op.repo.branch+". ")+url+"/commit/"+(op.merged || op.commit) :
      op.stage==="opened" ? url+"/pull/"+op.number+(op.action==="checks" ? " · Not ready to merge. Check reviews and CI, then send /git merge again." : " · Send /git merge to check and merge.") :
      op.stage==="pushed" ? "Pushed "+url+"/tree/"+op.branch+" · Send /git pr to open a pull request." :
      op.stage==="cancelled" && op.review && !op.review.files.length ? "No changes to publish." : "Delivery stopped. Check Deliver changes.";
    db.prepare("UPDATE turns SET answer=? WHERE id=? AND taskId=? AND local=1").run(result,op.chat.turnId,op.taskId);
    delete op.chat;
  }
  const active=Number(!["cancelled","done"].includes(op.stage));
  db.prepare("INSERT INTO transfers VALUES(?,?,?,?) ON CONFLICT(taskId) DO UPDATE SET active=excluded.active,data=excluded.data")
    .run(op.taskId,op.projectId,active,JSON.stringify(op));
  if (op.delivery && actor) db.prepare("INSERT INTO publish_events VALUES(?,?,?,?,?,?,?,?,?,?)")
    .run(op.id,op.taskId,Date.now(),actor,op.source.device,op.action ?? "review",op.repo.id,
      op.action==="main" || op.action==="merge" ? op.repo.branch : op.branch,op.merged ?? op.commit ?? null,op.error ? "failed" : op.stage);
  if (actor) db.prepare("INSERT INTO transfer_events VALUES(?,?,?,?,?,?,?)").run(op.id,op.taskId,Date.now(),actor,
    op.claim?.device ?? op.source.device,op.stage,op.commit ?? null);
}
export function transferView(db,id,now) {
  const op=operation(db,id);
  if (!op || op.stage==="cancelled") return;
  const {stage,target,review,commit,error,repo,branch}=op;
  return {id:op.id,stage,target:target.execution,review,commit,error,repo,branch,
    ...(op.delivery && {delivery:true,action:op.action,checks:op.checks,tests:op.tests,number:op.number,ready:op.ready,
      merged:op.merged,main:op.main,allowMain:repo.branch==="main" && permitted(process.env.DECK_MAIN_REPOSITORIES,repo.id)}),
    busy:!!op.claim && op.claim.seen>now-leaseMs,interrupted:!!op.claim && op.claim.seen<=now-leaseMs};
}
export function locked(db,projectId) {
  return !!db.prepare("SELECT 1 FROM transfers WHERE projectId=? AND active=1").get(projectId);
}

export function changeTransfer(db,body,now) {
  const {taskId,thread,project,execution,decision,operationId}=body;
  const task=db.prepare(`SELECT k.*,a.profile FROM tasks k JOIN agents a ON a.id=k.thread
    WHERE k.id=? AND k.thread=? AND k.project=?`).get(taskId,thread,project);
  const source=binding(db,taskId);
  ensure(task && source && body.routeRevision===source.routeRevision,"Refresh the task location.");
  const actor=process.env.DECK_LOGIN || "operator";
  const delivery=decision==="previewDelivery";
  if (decision==="begin" || delivery) {
    const repo=repositoryFor(db,project);
    ensure(repo,"Stay on this host or connect a reviewed GitHub repository first. No files were copied.");
    ensure(enabled() && (delivery || (execution!==source.execution && ["cloud","local"].includes(execution))),"Choose another location.");
    if (delivery) publicationAllowed(repo,"preview");
    const target=delivery ? source : preference(db,execution);
    if (target.execution==="local") ensure(db.prepare("SELECT 1 FROM mac_devices,json_each(grants) WHERE device=? AND value=? AND revoked=0")
      .get(target.device,source.projectId),"Approve this repository on the paired Mac first.");
    ensure(!locked(db,source.projectId) && !db.prepare(`SELECT 1 FROM turn_routes r JOIN turns t ON t.id=r.turnId
      WHERE r.projectId=? AND (r.reconcile OR t.status IN ('queued','running'))`).get(source.projectId),
      "Finish, stop or reconcile pending project work first.");
    ensure(!db.prepare("SELECT 1 FROM delegations WHERE childTaskId=?").get(taskId),"Keep helper work on the original host.");
    const profile=JSON.parse(task.profile);
    const id=randomUUID();
    const last=db.prepare("SELECT activity FROM turns WHERE taskId=? AND local=0 ORDER BY rowid DESC LIMIT 1").get(taskId);
    const tests=last?.activity.match(/Tests (?:passed|failed) \(exit -?\d+\)/g) ?? [];
    put(db,{id,taskId,delivery,tests,projectId:source.projectId,source,target,repo,stage:"inspect",workspaceId:workspaceId(db,taskId),
      requireExisting:!!db.prepare("SELECT 1 FROM task_checkouts WHERE taskId=?").get(taskId),
      provider:profile.provider,model:profile.model,checkpoint:task.revision,branch:(delivery ? "deck/review-" : "deck/transfer-")+id},actor);
    return taskId;
  }
  const op=operation(db,taskId);
  ensure(op && op.id===operationId && !["done","cancelled"].includes(op.stage),"Review the current request.");
  if (op.claim) {
    ensure(op.claim.seen<=now-leaseMs && decision==="recover","Wait for the worker. Confirm a stopped attempt before recovery.");
    op.claim=undefined;
    if (op.chat && op.stage==="inspect") {
      op.stage="failed";
      op.error="Inspection interrupted. End review and send a new command.";
    }
    // Recovery never repeats a push.
    else if (op.stage==="deliver") {
      op.uncertain=op.action;op.stage=["main","push"].includes(op.action)?"uncertain":"failed";
      op.error="Previous action interrupted. Check the result before continuing.";
    } else if (op.stage==="publish") op.stage="recover";
    else if (op.stage!=="inspect") {op.stage="failed";op.error="Inspect the destination before starting another handoff.";}
  } else if (op.delivery) {
    if (decision==="cancel") {
      op.stage="cancelled";
      if (op.review) delete op.review.diff;
    } else {
      const allowed={review:["commit"],committed:["push","main"],pushed:["pr"],opened:["checks","merge"],uncertain:["verify"]};
      ensure(allowed[op.stage]?.includes(decision) && op.review?.tree===body.tree && body.commit===op.commit &&
        body.destination===(["main","merge"].includes(decision)?op.repo.branch:op.branch),"Review the exact commit and destination again.");
      publicationAllowed(op.repo,decision);
      ensure(decision!=="merge" || op.ready,"Check the pull request first.");
      if (decision==="main") {
        ensure(body.confirmation==="push main","Type push main to approve the destination.");
        op.confirmation=body.confirmation;
      }
      op.error=undefined;op.action=decision;op.stage="deliver";
    }
  } else if (decision==="recover" && op.stage==="uncertain") {
    op.stage="recover";op.error=undefined;
  } else if (decision==="cancel") op.stage="cancelled";
  else if (decision==="latest" && ["inspect","review","failed"].includes(op.stage)) {
    op.stage="prepare";op.commit=op.review?.remote;op.ref=op.repo.branch;op.error=undefined;
  } else if (decision==="transfer" && op.stage==="review") {
    publicationAllowed(op.repo,"transfer");
    ensure(op.review.tree===body.tree && op.review.files.length,"Review the current files.");
    op.stage="publish";
  } else throw Error("Stale handoff decision.");
  put(db,op,actor);
  return taskId;
}

function complete(db,op,response) {
  if (response.error) {
    op.error=String(response.error).slice(0,350);
    if (op.delivery && ["main","push"].includes(op.action)) { op.uncertain=op.action;op.stage="uncertain"; }
    else if (op.delivery && ["checks","merge"].includes(op.action)) { op.stage="opened";op.ready=false; }
    else op.stage=op.stage==="publish" ? "uncertain" : "failed";
    return;
  }
  if (op.stage==="inspect") {
    const {base,head,tree,remote,files,commits,branch}=response;
    ensure([base,head,tree,remote].every(hash) && Array.isArray(files) && files.length<=300 &&
      files.every(f=>typeof f==="string" && f.length<512) && Array.isArray(commits) && commits.every(hash) &&
      typeof branch==="string","Invalid review.");
    op.review={base,head,tree,remote,files,commits,branch};
    if (op.delivery) {
      ensure(typeof response.diff==="string" && response.diff.length<=120000,"Review unavailable.");
      op.review.diff=response.diff;
    }
    op.stage="review";
  } else if (op.stage==="deliver") {
    ensure(hash(response.commit) && (op.action==="commit" || response.commit===op.commit),"Commit changed.");
    op.commit=response.commit;
    if (op.action==="commit") op.stage="committed";
    else if (op.action==="push" || op.action==="verify" && !response.main) op.stage="pushed";
    else if (op.action==="pr") {
      ensure(Number.isSafeInteger(response.number),"Invalid pull request.");
      op.number=response.number;op.stage="opened";
    } else if (op.action==="checks") {
      ensure(Array.isArray(response.checks) && response.checks.every(c=>typeof c==="string"),"Checks unavailable.");
      op.checks=response.checks;op.ready=response.ready===true;op.stage="opened";
    } else {
      ensure(response.main===true || hash(response.merged),"Check the result on GitHub.");
      op.main=response.main;op.merged=response.merged;op.stage="done";
      delete op.review.diff;
    }
  } else if (op.stage==="publish" || op.stage==="recover") {
    ensure(hash(response.commit) && response.tree===op.review.tree,"Unexpected transfer commit.");
    op.commit=response.commit;op.ref=op.branch;op.stage="prepare";
  } else if (op.stage==="prepare") {
    ensure(hash(response.commit) && (!op.commit || response.commit===op.commit),"Destination commit changed.");
    const task=db.prepare("SELECT k.revision,a.profile FROM tasks k JOIN agents a ON a.id=k.thread WHERE k.id=?").get(op.taskId);
    const profile=JSON.parse(task.profile);
    ensure(profile.provider===op.provider && profile.model===op.model && task.revision===op.checkpoint,"Checkpoint or runtime changed.");
    if (op.target.execution==="cloud") db.prepare("INSERT OR REPLACE INTO task_checkouts VALUES(?,?,?)")
      .run(op.taskId,op.id,response.commit);
    ensure(db.prepare("UPDATE task_routes SET execution=?,device=?,revision=revision+1 WHERE taskId=? AND revision=? AND device=?")
      .run(op.target.execution,op.target.device,op.taskId,op.source.routeRevision,op.source.device).changes,"Location changed.");
    op.commit=response.commit;op.stage="done";
  }
}

export function exchangeOperation(db,poll,device,now) {
  if (!poll.operations || !enabled()) return;
  const reply=poll.operation;
  const rows=db.prepare("SELECT data FROM transfers WHERE active=1").all();
  for (const row of rows) {
    const op=JSON.parse(row.data);
    const expected=op.stage==="prepare"?op.target:op.source;
    if (expected.device!==device || !["inspect","publish","prepare","recover","deliver"].includes(op.stage)) continue;
    if (op.claim) {
      if (op.claim.owner!==poll.owner || op.claim.seen<=now-leaseMs || reply?.attempt!==op.claim.attempt) continue;
      op.claim.seen=now;
      if (reply.result) {
        try {
          const folder=db.prepare("SELECT project FROM tasks WHERE id=?").get(op.taskId).project;
          ensure(repositoryFor(db,folder)?.id===op.repo.id,"Connection changed.");
          complete(db,op,reply.result);
          recordCheckout(db,op.taskId,reply.result.checkout,now);
          if (op.chat) advanceChat(op);
        } catch (error) { op.stage="failed";op.error=error.message; }
        op.claim=undefined;
      }
      put(db,op,reply.result ? device : undefined);
      return;
    }
    if (op.stage==="deliver" || op.stage==="publish") {
      try { publicationAllowed(op.repo,op.action); }
      catch { op.error="Publishing permission changed.";op.stage="failed";put(db,op,device);continue; }
    }
    if (reply || process.env.DECK_DRAIN==="1" || (device==="cloud" && !poll.repositories)) continue;
    if (device!=="cloud" && !poll.capabilities?.some(c=>c.projectId===op.projectId && c.provider===op.provider)) continue;
    const folder=db.prepare("SELECT project FROM tasks WHERE id=?").get(op.taskId).project;
    try { ensure(repositoryFor(db,folder)?.id===op.repo.id,"Connection changed."); }
    catch { op.stage="failed";op.error="Repository access changed.";put(db,op,device);continue; }
    op.claim={attempt:randomUUID(),owner:poll.owner,seen:now,device};
    put(db,op,device);
    return op;
  }
}
