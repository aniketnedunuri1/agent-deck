import { decisionAnswer, inherited, installMemory, learnPending, suggestions } from "./resident-memory.mjs";
import { safeProgress } from "./resident-progress.mjs";
import { cloudForgeTarget, installCloudForge, preparePlanner, cloudAssignment, plannerInstructions, completePlanner, checkAssignment, forgeWork } from "./resident-cloud-forge.mjs";
import { recordCheckout, checkoutView, chatDelivery, installTransfers, locked, transferView, changeTransfer, exchangeOperation, workspaceId } from "./resident-transfer.mjs";
import { approvedRepository, repositories, connection, repositoryFor } from "./resident-repositories.mjs";
import { createProject } from "./resident-cloud.mjs";
import { installRecovery, trackWrite, holdWrite, reviewFor, resumeWrite } from "./resident-recovery.mjs";
import { binding, checkBinding, eligibleHost, enabled, enroll, expireMac, installHosts, interrupt, leaseMs, macSession, preference, routingInfo } from "./resident-hosts.mjs";
// One authoritative queue. Provider execution stays in the worker process.
// Start "node scripts/residents.mjs worker" to run jobs independently.
import { cardActivity, decodeChatImages, historyBudget } from "./resident-cloud.mjs";
import { award, companions, installCompanions } from "./resident-companions.mjs";
import { displayProjects, catalog, cloudFolder, sharedRoot } from "./resident-cloud.mjs";
import { randomUUID, createHash } from "node:crypto";
import { mkdirSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { executeTurn, hostMemory, memorySample } from "./resident-execution.mjs";
import { attachPlans, coordinate, installPlans, planFor, planStep } from "./resident-plans.mjs";
import { assignForge, assignmentFor, forgeBrief, installAssignments, delegate, delegationsFor, hasPendingDelegation, installDelegation, linkRetry } from "./resident-delegation.mjs";
import { installAccess, folderAccess, setAccess, forgetAccess } from "./resident-access.mjs";
import { verificationDigest, verifyWorkspace } from "./resident-verification.mjs";
import { managedWorkspace, validatePrimary, checkProject, installProjects, grantProject, revokeProject, projectsFor, selectedProject } from "./resident-projects.mjs";
import { installThreads, accountKey, checkNative, nativeSession, nativeState, resetNative, blockNative } from "./resident-threads.mjs";
import { restricted, permissions, verifyPermissions } from "./resident-permissions.mjs";
import { redactSecrets, personalDefaults, macPermissions, desktopProfileFor } from "./resident-codex.mjs";
import { projectNode } from "./resident-node.mjs";
import { prepareDependencies } from "./resident-dependencies.mjs";
import { initWorktrees, prepareWorktree, validateWorktree, getWorktree, finishWorktree } from "./resident-worktree.mjs";
import { capture, finishCleanup, prTarget, updateExistingPR, workspaceAction } from "./resident-delivery.mjs";
import { localLocation, lookupPull } from "./resident-location.mjs";
import { personalSkillNames } from "./resident-skills.mjs";
import { isContinuation, memoryRequest, routePrompt, suggestPR, teamRequest } from "./resident-routing.mjs";
import { localMemoryAnswer, changeTask, continuationContext, ensureGeneral, factsFor, installTasks, projectFor, taskContext, taskForSend, tasksFor } from "./resident-tasks.mjs";
import { authorizeSend, changeControl, dispatchable, installSessions, invalidateSessions, sessionControl, sessionRows } from "./resident-sessions.mjs";
import { activeGrant, checkWrite, decideCommand, installApprovals, pendingCommands, rememberWrites, requestCommand, revokeWrites } from "./resident-approvals.mjs";
export { ControlConflict } from "./resident-sessions.mjs";

const cloud = process.env.DECK_WORKSPACE && realpathSync(process.env.DECK_WORKSPACE);
export const dataDir = path.resolve(
  process.env.DECK_RESIDENTS_DIR || path.join(homedir(), "Library", "Application Support", "Agent Deck", "residents-v1"),
  cloud ? "cloud-" + createHash("sha256").update(cloud).digest("hex") : "local"
);

const shared = sharedRoot();
// Configured by the private host operator. Legacy clients stay read-only
// unless they provide their original exact-message approval.
const defaultEdits = !!shared && process.env.DECK_SHARED_EDITS === "1";

const maxSlots = 10;
const MiB = 1024 ** 2;
const day = now => new Date(now).toISOString().slice(0,10);
const turnFields = "id,thread,taskId,agent,prompt,answer,source,status,activity,error,createdAt,provider,model,effort,reason,local,durationMs,inputTokens,outputTokens,rating,permissions,runner";

function open() {
  if (cloud && process.env.DECK_OUTBOUND_WORKER === "1") {
    // Resolve the nearest existing ancestor before creating any directories.
    let ancestor = dataDir;
    while (!statSync(/* turbopackIgnore: true */ ancestor,{throwIfNoEntry:false})) ancestor=path.dirname(ancestor);
    const resolved = realpathSync(/* turbopackIgnore: true */ ancestor);
    if (cloud === path.parse(cloud).root || resolved.startsWith(cloud + path.sep) || resolved === cloud) {
      throw new Error("Keep outbound queue data outside the workspace.");
    }
  }
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path.join(dataDir,"state.sqlite"));
  db.exec(`
    PRAGMA busy_timeout=5000;
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS agents(
      id TEXT PRIMARY KEY, profile TEXT NOT NULL, paused INTEGER DEFAULT 0,
      nextRun INTEGER, runDay TEXT, attempts INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS settings(
      singleton INTEGER PRIMARY KEY CHECK(singleton=1), provider TEXT, model TEXT, cliOnly INTEGER
    );
    CREATE TABLE IF NOT EXISTS rooms(id TEXT PRIMARY KEY, name TEXT NOT NULL, members TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS turns(
      id TEXT PRIMARY KEY, thread TEXT NOT NULL, agent TEXT NOT NULL REFERENCES agents(id),
      request TEXT NOT NULL, prompt TEXT NOT NULL, source TEXT NOT NULL, createdAt INTEGER NOT NULL,
      status TEXT DEFAULT 'queued', answer TEXT DEFAULT '', error TEXT DEFAULT '', activity TEXT DEFAULT '',
      provider TEXT, model TEXT, cancelled INTEGER DEFAULT 0, UNIQUE(request,agent)
    );
    CREATE INDEX IF NOT EXISTS threadTurns ON turns(thread);
    CREATE INDEX IF NOT EXISTS jobQueue ON turns(status);
    CREATE TABLE IF NOT EXISTS worker(singleton INTEGER PRIMARY KEY CHECK(singleton=1), owner TEXT, seen INTEGER);
    CREATE TABLE IF NOT EXISTS host(
      singleton INTEGER PRIMARY KEY CHECK(singleton=1), maxConcurrent INTEGER DEFAULT 10 CHECK(maxConcurrent BETWEEN 1 AND 10),
      memoryLimited INTEGER DEFAULT 0, lastLaunch INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS outbound(
      singleton INTEGER PRIMARY KEY CHECK(singleton=1), owner TEXT, sequence INTEGER, lastBatch INTEGER
    );
    CREATE TABLE IF NOT EXISTS providerLimits(provider TEXT PRIMARY KEY, untilMs INTEGER NOT NULL);
  `);
  if (!db.prepare("SELECT 1 FROM pragma_table_info('turns') WHERE name='taskId'").get()) {
    try { transaction(db,()=>installTasks(db)); }
    catch (error) { db.close(); throw error; }
  }
  const missing = (table,column) => !db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name=?").get(table,column);
  if (missing("tasks","reasoning") || missing("turns","effort")) {
    try {
      transaction(db,()=>{
        if (missing("tasks","reasoning")) db.exec(`
          ALTER TABLE tasks ADD COLUMN reasoning TEXT NOT NULL DEFAULT 'auto';
          ALTER TABLE tasks ADD COLUMN checkpointEdited INTEGER NOT NULL DEFAULT 0;
          UPDATE tasks SET checkpointEdited=1 WHERE revision>0;
        `);
        if (missing("turns","effort")) db.exec(`
          ALTER TABLE turns ADD COLUMN effort TEXT NOT NULL DEFAULT '';
          ALTER TABLE turns ADD COLUMN reason TEXT NOT NULL DEFAULT 'Original profile';
          ALTER TABLE turns ADD COLUMN local INTEGER NOT NULL DEFAULT 0;
          ALTER TABLE turns ADD COLUMN durationMs INTEGER;
          ALTER TABLE turns ADD COLUMN inputTokens INTEGER;
          ALTER TABLE turns ADD COLUMN outputTokens INTEGER;
          ALTER TABLE turns ADD COLUMN rating INTEGER;
        `);
      });
    } catch (error) { db.close(); throw error; }
  }
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='delegations'").get()) {
    try { transaction(db,()=>installDelegation(db)); }
    catch (error) { db.close(); throw error; }
  }
  if (missing("tasks","archived")) transaction(db,()=>{
    if (missing("tasks","archived")) db.exec(`
      ALTER TABLE tasks ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE tasks ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE tasks ADD COLUMN renamed INTEGER NOT NULL DEFAULT 0;
    `);
  });
  if (missing("turns","permissions")) transaction(db,()=>{
    if (missing("turns","permissions")) db.exec(`
      ALTER TABLE turns ADD COLUMN permissions TEXT;
      ALTER TABLE turns ADD COLUMN profileModel TEXT;
    `);
  });
  if (missing("turns","runner")) transaction(db,()=>installThreads(db));
  if (missing("turns","controllerRevision")) transaction(db,()=>installSessions(db));
  if (missing("turns","writeGrant")) transaction(db,()=>installApprovals(db));
  if (missing("turns","prUpdate")) transaction(db,()=>{
    if (missing("turns","prUpdate")) db.exec("ALTER TABLE turns ADD COLUMN prUpdate TEXT");
  });
  if (missing("turns","trace")) transaction(db,()=>{
    if (missing("turns","trace")) db.exec("ALTER TABLE turns ADD COLUMN trace TEXT NOT NULL DEFAULT ''");
  });
  if (missing("turns","routeContext")) transaction(db,()=>{
    if (missing("turns","routeContext")) db.exec(`
      ALTER TABLE turns ADD COLUMN routeContext TEXT;
      ALTER TABLE turns ADD COLUMN resolvedModel TEXT;
    `);
  });
  db.exec("CREATE TABLE IF NOT EXISTS folder_limits(grantId TEXT PRIMARY KEY REFERENCES write_grants(id) ON DELETE CASCADE)");
  installProjects(db);
  installAccess(db);
  if (missing("turns","accessRevision")) transaction(db,()=>{
    if (missing("turns","accessRevision")) db.exec(`
      ALTER TABLE turns ADD COLUMN accessRevision INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE turns ADD COLUMN verification TEXT;
    `);
  });
  installAssignments(db);
  installPlans(db);
  initWorktrees(db);
  db.exec(`CREATE TABLE IF NOT EXISTS resident_pull_checks(
    project TEXT, repo TEXT, branch TEXT, number INTEGER, head TEXT, checkedAt INTEGER NOT NULL,
    PRIMARY KEY(project,repo,branch)
  )`);
  if (shared) {
    installCloudForge(db);
    installCompanions(db);
    installTransfers(db);
    db.exec("CREATE TABLE IF NOT EXISTS repository_grants(folder TEXT PRIMARY KEY,repository TEXT NOT NULL,revoked INTEGER DEFAULT 0)");
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='task_routes'").get()) transaction(db,()=>installHosts(db));
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='write_blocks'").get()) transaction(db,()=>installRecovery(db));
    db.exec(`CREATE TABLE IF NOT EXISTS chat_images(
      turnId TEXT PRIMARY KEY REFERENCES turns(id) ON DELETE CASCADE, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS chat_reviews(
      builder TEXT PRIMARY KEY REFERENCES turns(id) ON DELETE CASCADE, project TEXT NOT NULL)`);
  }
  // Display preferences never delete a task or change its agent's identity.
  if (shared && !db.prepare("SELECT 1 FROM sqlite_schema WHERE name='chat_cards'").get()) transaction(db,()=>{
    db.exec(`CREATE TABLE IF NOT EXISTS chat_cards(
      taskId TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
      label TEXT, closed INTEGER NOT NULL DEFAULT 0, seen INTEGER NOT NULL DEFAULT 0
    );
    INSERT OR IGNORE INTO chat_cards(taskId,seen)
      SELECT t.taskId,max(t.createdAt) FROM turns t JOIN agents a ON a.id=t.thread
      WHERE json_extract(a.profile,'$.chat')=1 AND t.status='completed' GROUP BY t.taskId`);
  });
  installMemory(db);
  if (shared && missing("turn_timing","progress")) transaction(db,()=>{
    if (missing("turn_timing","progress")) db.exec("ALTER TABLE turn_timing ADD COLUMN progress TEXT");
  });
  if (missing("turn_timing","answerReady")) transaction(db,()=>{
    if (missing("turn_timing","answerReady")) db.exec(`
      ALTER TABLE turn_timing ADD COLUMN firstAnswer INTEGER;
      ALTER TABLE turn_timing ADD COLUMN answerReady INTEGER;`);
  });
  return db;
}

function transaction(db, work, readOnly=false) {
  db.exec(readOnly ? "BEGIN" : "BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function ceiling(db) {
  return db.prepare("SELECT maxConcurrent FROM host").get()?.maxConcurrent ?? maxSlots;
}

function settings(db) {
  const saved = db.prepare("SELECT provider,model,cliOnly FROM settings").get();
  const maxConcurrent = ceiling(db);
  if (saved) return {...saved, cliOnly: !!saved.cliOnly, maxConcurrent};
  // Preserve pre-existing installations that deliberately configured API agents.
  const hasApi = db.prepare("SELECT 1 FROM agents WHERE json_extract(profile,'$.provider')='compatible' LIMIT 1").get();
  return {provider:"codex",model:"",cliOnly:!hasApi,maxConcurrent};
}

function resident(row, now) {
  return { runner:"exec", permissions:restricted, ...JSON.parse(row.profile), id:row.id, paused:!!row.paused, nextRun:row.nextRun,
    runsToday: row.runDay === day(now) ? row.attempts : 0 };
}

// Selecting another installation only opens its own sign-in page. Never send
// credentials, a thread identifier, or even a health probe to these origins.
function hostInfo() {
  const links = new Set();
  for (const value of (process.env.DECK_RESIDENT_HOSTS || "").split(",")) {
    const url = URL.parse(value.trim());
    if (url?.protocol === "https:" && !url.username && !url.password && url.href === url.origin+"/" &&
        url.host !== process.env.DECK_HOST) links.add(url.origin);
  }
  const name = cloud ? process.env.DECK_HOST || "Cloud preview" : "Local host";
  return {name,links:[...links].slice(0,12),outbound:!!cloud && process.env.DECK_OUTBOUND_WORKER === "1"};
}

// Keep the Mac dashboard independent of terminal scans. Only return roster
// metadata, aggregate progress and a bounded preview for active cloud chats.
// Imported exchanges and private agent notes stay out of previews.
function sharedCatalog(db) {
  const projects=catalog(cloud,shared);
  if (enabled()) {
    const approved=repositories();
    for (const project of projects) {
      db.prepare("INSERT OR IGNORE INTO logical_projects VALUES(?,lower(hex(randomblob(16))))").run(project.folder);
      project.repository=connection(db,project.folder);
      const repo=project.repository;
      if (repo && !approved.some(r=>r.id===repo.id && r.name===repo.name && r.branch===repo.branch)) repo.revoked=true;
      project.projectId=db.prepare("SELECT projectId FROM logical_projects WHERE folder=?").get(project.folder).projectId;
    }
  }
  return displayProjects(projects);
}

export function dashboard() {
  if (!shared) throw Error("Shared projects are unavailable.");
  const db=open();
  try {
    return transaction(db,()=>{
      const now=Date.now();
      const rows=sessionRows(db,now);
      const regular=new Set(db.prepare("SELECT id FROM agents WHERE json_extract(profile,'$.chat')=1").all().map(a=>a.id));
      const counts=new Map(db.prepare(`SELECT taskId,min(createdAt) AS startedAt,
        max(createdAt) FILTER(WHERE status='completed' AND local=0) AS reply
        FROM turns GROUP BY taskId`).all().map(row=>[row.taskId,row]));
      const cards=new Map(db.prepare("SELECT * FROM chat_cards").all().map(card=>[card.taskId,card]));
      const projects=sharedCatalog(db);
      const partners=companions(db,projects,rows.filter(row=>regular.has(row.thread)));
      for (const row of rows) {
        Object.assign(row,binding(db,row.taskId));
        if (!regular.has(row.thread)) continue;
        const stats=counts.get(row.taskId);
        const card=cards.get(row.taskId);
        row.startedAt=stats?.startedAt;
        row.label=card?.label;
        row.closed=!!card?.closed;
        row.unseen=stats?.reply > (card?.seen ?? 0) ? stats.reply : undefined;
      }
      cardActivity(db,rows);
      const online=db.prepare("SELECT seen FROM worker").get()?.seen > now-leaseMs;
      return {rows,projects,partners,online,defaultEdits,repositories:repositories(),...routingInfo(db,now)};
    },!enabled());
  } finally { db.close(); }
}

export function rewardCompanion(body) {
  const partners=dashboard().partners;
  const db=open();
  try { transaction(db,()=>award(db,partners,body)); }
  finally { db.close(); }
}

export function listSessions() {
  const db=open();
  try { return transaction(db,()=>sessionRows(db,Date.now()),true); }
  finally { db.close(); }
}

export function snapshot(thread,requestedProject,controller) {
  const db = open();
  try {
    return transaction(db, () => {
      const now = Date.now();
      const agents = db.prepare(`SELECT a.*, l.untilMs FROM agents a LEFT JOIN providerLimits l
        ON json_extract(a.profile,'$.provider')=l.provider AND l.untilMs>? ORDER BY a.rowid`).all(now)
        .map(row=>({...resident(row,now),providerLimitedUntil:row.untilMs}));
      const rooms = db.prepare("SELECT * FROM rooms ORDER BY rowid").all().map(r=>({...r,members:JSON.parse(r.members)}));
      for (const agent of agents) {
        agent.projects = projectsFor(db,agent);
        if (!cloud && agent.provider==="codex")
          agent.access=agent.projects.map(folder=>folderAccess(db,agent.id,folder,agent.permissions));
      }
      const direct = agents.find(a=>a.id===thread);
      const project = direct ? selectedProject(direct,requestedProject)
        : rooms.some(r=>r.id===thread) ? projectFor(db,thread) : null;
      if (shared && direct && requestedProject && project!==requestedProject)
        throw Error("Project access unavailable. The original conversation is retained.");
      const tasks = project ? tasksFor(db,thread,project) : [];
      for (const task of tasks) {
        if (shared) {
          const recovery=reviewFor(db,task.id);
          Object.assign(task,binding(db,task.id),{transfer:transferView(db,task.id,now),recovery,reconcile:!!recovery});
        }
        if (shared && task.routeRevision) task.checkout=checkoutView(db,task);
        if (direct) task.control = sessionControl(db,task.id,now,controller);
        task.worktree = getWorktree(db,task.id);
        task.native = nativeState(db,task.id);
      }
      const facts = direct ? factsFor(db,thread,project) : [];
      const turns = project ? db.prepare(`SELECT ${turnFields},
        coalesce((SELECT parent FROM side_questions WHERE task=turns.taskId),
          (SELECT parent FROM independent_tasks WHERE task=turns.taskId)) AS parentTask,
        ${shared && direct ? "(SELECT progress FROM turn_timing WHERE turn=turns.id) AS progress," : ""}
        (SELECT claimed-createdAt FROM turn_timing WHERE turn=turns.id) AS queueMs,
        (SELECT launched-claimed FROM turn_timing WHERE turn=turns.id) AS setupMs,
        (SELECT firstActivity-createdAt FROM turn_timing WHERE turn=turns.id) AS firstActivityMs,
        (SELECT firstAnswer-createdAt FROM turn_timing WHERE turn=turns.id) AS firstAnswerMs,
        (SELECT answerReady-createdAt FROM turn_timing WHERE turn=turns.id) AS answerReadyMs,
        (SELECT finished-createdAt FROM turn_timing WHERE turn=turns.id) AS totalMs,${shared ? `(SELECT json_array_length(payload) FROM chat_images WHERE turnId=turns.id) AS imageCount,
        (SELECT CASE WHEN planner=turns.id THEN 'planner' ELSE 'implementation' END FROM cloud_forge
          WHERE planner=turns.id OR implementation=turns.id) AS handoff,` : ""}${!cloud && direct ? "trace,prUpdate,verification,request LIKE 'repair:%' AS repair," : ""}resolvedModel,controllerRevision,coalesce(dispatchOrder,rowid) AS sequence FROM turns WHERE thread=?
        AND taskId IN (SELECT id FROM tasks WHERE thread=? AND project=?) ORDER BY rowid`).all(thread,thread,project) : [];
      const seen = db.prepare("SELECT seen FROM worker").get()?.seen;
      const online = seen != null && seen > now - leaseMs;
      const counts = db.prepare(`SELECT count(*) FILTER (WHERE status='running') AS running,
        count(*) FILTER (WHERE status='queued') AS queued FROM turns WHERE status IN ('running','queued')`).get();
      const memory = online && (counts.queued || counts.running) ? db.prepare("SELECT memoryLimited FROM host").get()?.memoryLimited : 0;
      const memoryLimited = counts.queued > 0 && (memory===1 || memory===4);
      if (memory===2 || memory===4) counts.pressure = memory===2 ? "elevated" : "critical";
      const delegations = direct ? delegationsFor(db,thread,project) : [];
      for (const turn of turns) {
        turn.permissions = savedScope(turn);
        if (turn.progress) turn.progress=JSON.parse(turn.progress);
        else delete turn.progress;
        if (!turn.handoff) delete turn.handoff;
        if (turn.repair) turn.repair=true;
        else delete turn.repair;
        if (turn.verification) turn.verification=JSON.parse(turn.verification);
        else delete turn.verification;
        if (turn.prUpdate) {
          const {repo,branch,number,head,issue}=JSON.parse(turn.prUpdate);
          turn.prUpdate={repo,branch,number,head,issue};
        } else delete turn.prUpdate;
      }
      const autoForge=defaultEdits && enabled() && direct && !direct.chat && direct.provider==="codex" &&
        /^commando$/i.test(direct.name) && !!cloudForgeTarget(db,thread,project);
      const writeGrant=direct && !cloud ? activeGrant(db,thread,project,accountKey) : null;
      const approvals=direct && online && !cloud ? pendingCommands(db,thread,project,now) : [];
      const folderOnly=!!writeGrant && !!db.prepare("SELECT 1 FROM folder_limits WHERE grantId=?").get(writeGrant);
      if (!cloud && direct) attachPlans(db,tasks,turns,delegations,thread,project);
      let forge=null;
      if (!cloud && direct?.name.toLowerCase()==="commando") {
        const byTurn=new Map(turns.map(t=>[t.id,t]));
        for (const task of tasks) {
          const brief=forgeBrief(byTurn.get(task.latestTurnId));
          if (brief && !delegations.some(d=>d.childTaskId===task.id || (d.parentTaskId===task.id && d.sourceTurnId))) {
            task.forgeBrief=brief;
          }
        }
        if (tasks.some(task=>task.forgeBrief)) forge=forgeRoute(db,thread,project);
      }
      return {...(shared && {autoForge,projects:sharedCatalog(db),defaultEdits,repositories:repositories(),...routingInfo(db,now)}),forge,folderOnly,writeGrant,approvals,project:direct ? project : null,personal:cloud ? null : personalDefaults(), host:hostInfo(), delegations, settings:settings(db), agents, rooms, turns, tasks, facts,
        suggestions:direct ? suggestions(db,thread,project) : [], inherited:direct ? inherited(db,thread,project) : [], online, capacity:{...counts,memoryLimited},
        expected: pending(db) || process.env.DECK_MANAGED_WORKER === "1"};
    }, !(shared && enabled()));
  } finally {
    db.close();
  }
}

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function field(value, name, limit, required=false) {
  check(typeof value === "string" && !value.includes("\0") && (limit===null || value.length <= limit) && (!required || value.trim()),
    limit===null ? `Invalid ${name}.` : `Invalid ${name} (maximum ${limit} characters).`);
  return value.trim();
}

function modelId(value, required=false) {
  const model = field(value,"model",100,required);
  check(!model || /^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/.test(model),"Invalid model ID.");
  return model;
}

function profile(input, id, previousLimit=null) {
  check(input && typeof input === "object","Missing profile.");
  const { dailyLimit=previousLimit, intervalMinutes, provider } = input;
  check(dailyLimit === null || (Number.isInteger(dailyLimit) && dailyLimit >= 1 && dailyLimit <= 100),
    "Use 1–100 runs per day or disable the limit.");
  check(Number.isInteger(intervalMinutes) && (!intervalMinutes || (intervalMinutes >= 15 && intervalMinutes <= 525600)),
    "Choose an interval of 15 minutes to 365 days, or 0 to disable.");
  check(["claude","codex","compatible"].includes(provider),"Unknown provider.");
  const model = modelId(input.model,provider === "compatible");
  const name = field(input.name,"name",64,true);
  const instructions = field(input.instructions,"instructions",null);
  const memory = field(input.memory,"memory",null);
  const routine = field(input.routine,"routine",4_000,!!intervalMinutes);
  let folder = shared ? cloudFolder(input.folder || cloud,cloud,shared) : cloud || field(input.folder,"folder",4096);
  if (!folder) {
    folder = managedWorkspace(dataDir,id);
  }
  check(path.isAbsolute(folder) && statSync(/* turbopackIgnore: true */ folder,{throwIfNoEntry:false})?.isDirectory(),"Choose an existing absolute folder.");
  const scope = permissions(input.permissions);
  check(!scope.mac,"Mac access requires a separate decision for each message.");
  if (cloud || provider!=="codex") verifyPermissions(scope);
  checkServers(scope);
  const runner = input.runner ?? "exec";
  check(runner==="exec" || (runner==="native" && !cloud && provider==="codex"),"Native sessions require local Codex.");
  return {runner, permissions:scope, name, instructions, memory, routine, intervalMinutes, provider, model, dailyLimit, folder:realpathSync.native(/* turbopackIgnore: true */ folder)};
}

function checkServers(scope) {
  if (scope.mcp === "inherit") {
    const {servers} = personalDefaults();
    check(scope.servers.every(s=>servers.includes(s)), "MCP approval unavailable. Review the approved server actions.");
  }
}

function savedScope(turn) {
  return turn.permissions == null ? restricted : permissions(JSON.parse(turn.permissions));
}

// Resolve names only at review. Ambiguous identities cannot silently pick a target.
function forgeRoute(db,thread,project) {
  if (cloud || !db.prepare("SELECT 1 FROM agents WHERE id=? AND lower(json_extract(profile,'$.name'))='commando'").get(thread)) return null;
  const matches=db.prepare(`SELECT id,profile FROM agents WHERE lower(json_extract(profile,'$.name'))='forge'
    AND (json_extract(profile,'$.folder')=? OR EXISTS
      (SELECT 1 FROM resident_projects WHERE agent=agents.id AND folder=?))`).all(project,project);
  if (matches.length!==1) return null;
  const {id,profile}=matches[0];
  const {provider,runner,model,permissions:scope}=JSON.parse(profile);
  if (provider!=="codex" || runner!=="native" || scope.mcp!=="restricted") return null;
  const access=folderAccess(db,id,project,scope);
  scope.files=access.files;
  let writeGrant=null;
  if (scope.files==="write") {
    writeGrant=activeGrant(db,id,project,accountKey);
    if (!writeGrant || !db.prepare("SELECT 1 FROM folder_limits WHERE grantId=?").get(writeGrant)) return null;
  }
  const {model:defaultModel,effort}=personalDefaults();
  const personal=scope.config==="personal" ? {model:defaultModel,effort} : null;
  return {id,provider,runner,model,permissions:scope,writeGrant,personal,...(access.revision && {access})};
}

// Generic helpers remain restricted. Forge can only use its own reviewed
// native route, even on a later follow-up, retry or worker restart.
function effective(db, profile, thread, agent, source, taskId, write=false) {
  if (shared && write) {
    check(thread===agent && source==="user" && profile.provider==="codex" && profile.runner==="exec" &&
      !db.prepare("SELECT 1 FROM delegations WHERE childTaskId=?").get(taskId),
      "Edits require a direct Codex chat.");
    verifyPermissions(profile.permissions);
    return {scope:{...restricted,files:"write"},runner:"exec"};
  }
  const local=!cloud && profile.provider==="codex" && thread===agent && source==="user";
  const folder=local && db.prepare("SELECT project FROM tasks WHERE id=? AND thread=?").get(taskId,thread)?.project;
  const base=permissions(profile.permissions);
  const access=folder ? folderAccess(db,agent,folder,base) : undefined;
  const scope=access ? {...base,files:access.files} : base;
  const assignment=assignmentFor(db,taskId);
  if (assignment) {
    check(!cloud && thread===agent && assignment.id===agent && source==="user" &&
      profile.name.toLowerCase()==="forge" && profile.runner==="native" && profile.provider==="codex",
      "Forge assignment requires the reviewed local Native session.");
    checkRoute(profile,assignment);
    verifyPermissions(scope,assignment.permissions);
    check(access && access.revision===(assignment.access?.revision ?? 0),"Folder access changed. Review a new Forge assignment.");
    if (assignment.permissions.files==="write") {
      check(assignment.writeGrant && db.prepare("SELECT 1 FROM folder_limits WHERE grantId=?").get(assignment.writeGrant),
        "Forge requires its original Folder only approval.");
    }
    return {scope:assignment.permissions,runner:assignment.runner,assignment,access};
  }
  if (cloud || profile.provider!=="codex" || thread!==agent || source!=="user" ||
      db.prepare("SELECT 1 FROM delegations WHERE childTaskId=?").get(taskId)) return {scope:restricted,runner:"exec"};
  return {scope:permissions(scope),runner:profile.runner ?? "exec",access};
}

// A location check is always for one already approved local conversation.
// Never run Git for an arbitrary path supplied by a caller.
function taskLocation(db,thread,project,taskId) {
  check(!cloud && typeof thread==="string" && typeof project==="string" && typeof taskId==="string" &&
    project && taskId && db.prepare("SELECT 1 FROM agents WHERE id=?").get(thread),"Choose a local agent task.");
  taskForSend(db,thread,taskId,project);
  return localLocation(db,dataDir,taskId,project);
}

function savePullCheck(db,project,repo,branch,pull,checkedAt) {
  db.prepare(`INSERT INTO resident_pull_checks(project,repo,branch,number,head,checkedAt) VALUES(?,?,?,?,?,?)
    ON CONFLICT(project,repo,branch) DO UPDATE SET number=excluded.number,head=excluded.head,checkedAt=excluded.checkedAt
    WHERE excluded.checkedAt>=resident_pull_checks.checkedAt`)
    .run(project,repo,branch,pull?.number ?? null,pull?.head ?? null,checkedAt);
}

export function currentLocation(thread,project,taskId) {
  const db=open();
  try {
    const location=taskLocation(db,thread,project,taskId);
    if (!location?.repo || !location.branch) return location;
    const pull=db.prepare("SELECT number,head,checkedAt FROM resident_pull_checks WHERE project=? AND repo=? AND branch=?")
      .get(project,location.repo,location.branch);
    return {...location,pull};
  } finally { db.close(); }
}

export async function checkPull({thread,project,taskId,repo,branch},run) {
  const db=open();
  try {
    const verify=()=>{
      const location=taskLocation(db,thread,project,taskId);
      check(repo && branch && location?.repo===repo && location.branch===branch,
        "The project or branch changed. Reopen the task before checking GitHub.");
    };
    verify();
    const checkedAt=Date.now();
    // Only this explicit action can start a read. No SQLite transaction
    // spans the network request, and revocation invalidates its response.
    const pull=await lookupPull(repo,branch,run);
    verify();
    savePullCheck(db,project,repo,branch,pull,checkedAt);
  } finally { db.close(); }
  return currentLocation(thread,project,taskId);
}

// Resolve only an already granted direct task. No caller-provided Git URL,
// skill directory or model-generated tool request can select a destination.
export function taskOptions(view,thread,project,taskId) {
  const db=open();
  try {
    check(!cloud && thread && project && taskId,"Choose a local task.");
    taskForSend(db,thread,taskId,project);
    const profile=JSON.parse(db.prepare("SELECT profile FROM agents WHERE id=?").get(thread)?.profile ?? "null");
    check(profile?.provider==="codex" && profile.runner==="native" &&
      !db.prepare("SELECT 1 FROM delegations WHERE childTaskId=?").get(taskId),"Choose a direct Native Codex task.");
    if (view==="skills" && profile.permissions.config==="personal") return personalSkillNames();
    check(view==="pr-preview" && profile.permissions.files==="write","Choose Personal for skills or Workspace write for delivery.");
    return previewPR(db,taskId,project);
  } finally { db.close(); }
}

function previewPR(db,taskId,project) {
  const target=prTarget(project);
  const worktree=getWorktree(db,taskId);
  if (!worktree) return {...target,tree:null};
  check(worktree.taskBranch && !worktree.delivery && !worktree.cleaning,
    "Use a new task or an editable managed task branch.");
  const dir=validateWorktree(db,taskId,project,dataDir);
  const {tree,diff,deleted}=capture(dir,worktree.base);
  check(!deleted.length,"Review file deletions separately.");
  check(!diff || worktree.base===target.base,"Task edits are on an older commit. Review them before updating this PR.");
  return {...target,tree:diff ? tree : null,diff};
}

function approvedPR(db,options,prompt,taskId,project,now,id) {
  const suggestion=suggestPR(prompt);
  const {number}=options.prApproval;
  check(suggestion!==null && (!suggestion || suggestion===number) && Number.isSafeInteger(number) && number>0,
    "Review one existing pull request number.");
  check(!db.prepare("SELECT 1 FROM turns WHERE taskId=? AND id<>? AND status IN ('queued','running')").get(taskId,id),
    "Wait for this task to finish before approving a PR update.");
  const {repo,branch,base,tree}=previewPR(db,taskId,project);
  const expected={repo,branch,base,tree};
  check(Object.entries(expected).every(([k,v])=>options.prApproval[k]===v),"PR target or task changes moved. Review again.");
  return {...expected,number,project,taskId,revision:options.controlRevision ?? 0,expires:now+30*60_000};
}

function checkRoute(profile, expected) {
  check(expected?.provider === profile.provider && expected.model === profile.model,
    "The provider or model changed. Review the profile before continuing.");
}

function statusText(db, thread, taskId, project) {
  const {task} = taskContext(db,{thread,taskId,project});
  const counts = db.prepare(`SELECT status,count(*) AS n FROM turns WHERE taskId=?
    AND status IN ('queued','running') GROUP BY status`).all(taskId);
  const assignment = db.prepare(`SELECT t.status,t.id FROM forge_assignments f
    JOIN delegations d ON d.childTaskId=f.childTaskId JOIN turns t ON t.id=d.turnId
    WHERE f.parentTaskId=? ORDER BY d.rowid DESC LIMIT 1`).get(taskId);
  const plan=planFor(db,taskId);
  return [task.title, plan && ["Plan · "+plan.state+" · "+plan.remaining+"/"+plan.budget+" runs unspent",
    ...plan.steps.map(s=>s.helper+" · "+s.status+" · "+s.turnId)].join("\n"), counts.map(c=>c.n+" "+c.status).join(" · ") || "No pending turns",
    assignment && "Forge assignment · " + assignment.status + " · " + assignment.id,
    ...[["Objective",task.objective],["Progress",task.progress],["Evidence",task.evidence],
      ["Pending decisions",task.decisions],["Next actions",task.nextActions],
      ["Latest reply · "+task.latestTurnId,task.latestAnswer]]
      .filter(([,value])=>value).map(([label,value])=>label+"\n"+value),
    !task.latestTurnId && "No completed replies yet."].filter(Boolean).join("\n\n");
}

function directBusy(db,project) {
  return db.prepare(`SELECT 1 FROM turns t JOIN tasks k ON t.taskId=k.id WHERE k.project=?
    AND t.status IN ('queued','running') AND json_extract(t.permissions,'$.direct')=1`).get(project);
}

function enqueue(db, thread, members, prompt, source, now, request=randomUUID(), requestedTask, options={}, retry) {
  const taskId = taskForSend(db,thread,requestedTask,options.project);
  if (source!=="routine" || retry) check(!db.prepare("SELECT 1 FROM workspace_locks WHERE taskId=? AND expires>?").get(taskId,now),
    "Wait for the workspace operation to finish.");
  const controlRevision=source==="routine" && !retry ? null : authorizeSend(db,taskId,now,options);
  const prior = db.prepare("SELECT thread,prompt,taskId FROM turns WHERE request=?").get(request);
  if (prior) {
    check(prior.thread === thread && prior.taskId === taskId && prior.prompt === prompt,"Request ID was already used.");
    return;
  }
  if (shared) {
    checkBinding(db,taskId,options,retry);
    check(!locked(db,binding(db,taskId).projectId),"Finish or cancel the project handoff first.");
  }
  // A new turn reopens the task. Duplicate requests above leave it archived.
  db.prepare("UPDATE tasks SET archived=0 WHERE id=? AND archived=1").run(taskId);
  if (shared) db.prepare("UPDATE chat_cards SET closed=0 WHERE taskId=? AND closed=1").run(taskId);
  const {reasoning} = db.prepare("SELECT reasoning FROM tasks WHERE id=?").get(taskId);
  const context = source==="user" && isContinuation(prompt) ? continuationContext(db,taskId) : undefined;
  const expectedContext = retry ? retry.routeContext : options.expectedContext;
  if (expectedContext!=null || (context && options.expectedRoutes && !request.startsWith("delegate:"))) {
    check(expectedContext===context?.version,"Task context changed. Review the follow-up before sending.");
  }
  const {expectedRoutes} = options;
  if (expectedRoutes !== undefined) {
    check(Array.isArray(expectedRoutes) && expectedRoutes.length === members.length && options.reasoning === reasoning,
      "Task routing changed. Review the selection and try again.");
  }
  const cliOnly = settings(db).cliOnly;
  const insert = db.prepare(`INSERT INTO turns(id,thread,taskId,agent,request,prompt,source,createdAt,provider,model,
    effort,reason,local,status,answer,error,permissions,profileModel,runner,accountKey,controllerRevision,writeGrant,routeContext,resolvedModel) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  for (const [index,agent] of members.entries()) {
    const profile = JSON.parse(db.prepare("SELECT profile FROM agents WHERE id=?").get(agent).profile);
    if (expectedRoutes) {
      check(expectedRoutes[index]?.id === agent,"Group membership changed.");
      checkRoute(profile,expectedRoutes[index]);
    }
    if (retry) checkRoute(profile,{...retry,model:retry.profileModel ?? retry.model});
    // The initial delegation link is installed immediately after enqueue.
    const runtime = effective(db,profile,thread,agent,request.startsWith("delegate:") ? "helper" : source,taskId,options.permissions?.files==="write");
    const side=db.prepare("SELECT 1 FROM side_attempts WHERE task=? AND request=?").get(taskId,request);
    const {scope,runner,assignment,access} = side ? {...runtime,scope:restricted,runner:"exec"} : runtime;
    const decision = routePrompt({...profile,permissions:scope},prompt,reasoning,context,source!=="routine");
    if (side && decision.blocked) throw Error(decision.blocked);
    if (side && profile.provider==="codex") Object.assign(decision,{effort:"low",reason:"Read-only side question"});
    if (retry && decision.blocked) throw Error(decision.blocked);
    const route = retry || decision;
    if (options.images !== undefined) {
      check(shared && !retry && !route.local && profile.chat && profile.provider==="codex" &&
        thread===agent && source==="user" && options.action==="send","Attach images to a regular Codex message.");
      decodeChatImages(options.images);
    }
    if (side && !retry && /^what did we decide about /i.test(prompt)) {
      const answer=decisionAnswer(factsFor(db,thread,options.project),prompt);
      if (answer) {
        insert.run(randomUUID(),thread,taskId,agent,request,prompt,source,now,profile.provider,"",
          "","Saved project decision",1,"completed",answer,"",null,profile.model,"exec",null,controlRevision,null,null,null);
        return;
      }
    }
    if (route.local) {
      if (source!=="routine" && memoryRequest(prompt)) {
        check(thread===agent && source==="user" && !retry && options.action==="send" &&
          !db.prepare("SELECT 1 FROM delegations WHERE childTaskId=?").get(taskId),"Use a direct conversation for memory commands.");
        const id=randomUUID(), project=projectFor(db,thread,options.project);
        insert.run(id,thread,taskId,agent,request,prompt,source,now,profile.provider,"",
          "",route.reason,1,"completed","","",null,profile.model,"exec",null,controlRevision,null,null,null);
        const answer=localMemoryAnswer(db,thread,project,id,prompt);
        db.prepare("UPDATE turns SET answer=? WHERE id=?").run(answer,id);
        return;
      }
      // One snapshot per request, even in rooms. Never seed context or consume a run.
      insert.run(randomUUID(),thread,taskId,agent,request,prompt,source,now,profile.provider,"",
        "",route.reason,1,"completed",statusText(db,thread,taskId,options.project),"",null,profile.model,"exec",null,controlRevision,null,null,null);
      return;
    }
    check(!db.prepare(`SELECT 1 FROM delegations d JOIN plan_steps s ON d.turnId=s.turnId WHERE d.childTaskId=?`).get(taskId),
      "Plan tasks are limited to the approved run. Start a separate task for new work.");
    check(!cliOnly || profile.provider !== "compatible","CLI only is enabled. Switch the API agent to a CLI before sending.");
    if (route.blocked && source !== "routine") throw new Error(route.blocked);
    check((options.runner ?? "exec")===runner && (!retry || retry.runner===runner),
      "Session runner changed. Review the task before sending.");
    const key = runner==="native" ? retry ? retry.accountKey : accountKey() : null;
    const session = runner==="native" ? checkNative(db,taskId,key) : null;
    // A broad grant is never derived from a folder approval, profile, helper
    // assignment or automated retry. Bind the reviewed profile to this turn.
    if (options.permissions?.mac || options.writeApproval?.mac) {
      check(!cloud && !assignment && thread===agent && source==="user" && runner==="native" &&
        scope.files==="write" && scope.config==="personal" && scope.mcp==="restricted" &&
        options.permissions?.mac && options.writeApproval?.mac===options.permissions.mac &&
        !options.writeApproval.remember && options.writeGrant===undefined && !options.prApproval &&
        ["send","retry"].includes(options.action),"Review Mac access for this message.");
      scope.mac=macPermissions(options.permissions.mac).id;
      const {desktop,direct}=options.permissions;
      check(options.writeApproval.desktop===desktop && options.writeApproval.direct===direct,
        "Review desktop tools and direct edits for this message.");
      if (desktop) scope.desktop=desktopProfileFor(desktop).id;
      if (direct) {
        check(direct===true && !getWorktree(db,taskId),"Start a new task to edit the project directly.");
        scope.direct=true;
      }
    }
    if (session) check(!!session.mac===!!scope.mac && !!session.direct===!!scope.direct && !!session.desktop===!!scope.desktop,"Start a new task to change Mac access.");
    if (retry) verifyPermissions(scope,savedScope(retry));
    verifyPermissions(scope,options.permissions);
    checkServers(scope);
    let grantId=null;
    const project=access?.folder ?? options.project ?? profile.folder;
    if (shared && source!=="routine") {
      cloudFolder(thread===agent ? project : profile.folder,cloud,shared);
      if (repositoryFor(db,project)) check(thread===agent && profile.provider!=="compatible","Use a direct CLI task for repository work.");
      if (scope.files==="write") check(options.project===project && ["send","retry"].includes(options.action),
        "Review this project before approving edits.");
    }
    if (!cloud && profile.provider==="codex") checkProject(db,agent,thread===agent ? project : profile.folder,dataDir);
    if (access) check((options.accessRevision ?? 0)===access.revision && (!retry || retry.accessRevision===access.revision),
      "Folder permissions changed. Review the folder and send a new message.");
    if (scope.direct) {
      check(!directBusy(db,project) && !db.prepare("SELECT 1 FROM workspace_locks WHERE project=? AND expires>?").get(project,now),
        "Wait for the active direct edit or workspace operation to finish.");
      check(!db.prepare("SELECT 1 FROM turns WHERE taskId=? AND status IN ('queued','running')").get(taskId),
        "Wait for pending work before starting a direct edit.");
    }
    if (assignment) check((options.writeGrant ?? null)===assignment.writeGrant && !options.writeApproval,
      "Use the reviewed Forge project approval.");
    if (options.writeGrant!==undefined) {
      check(runner==="native" && scope.files==="write" && !options.writeApproval,"Review workspace permissions.");
      checkWrite(db,agent,project,options.writeGrant,key,scope);
      grantId=options.writeGrant;
    } else if (options.useDefaultEdits===true) {
      check(defaultEdits && scope.files==="write" && !retry && options.action==="send" &&
        options.project===project && options.taskId===taskId && options.expectedRoutes &&
        source==="user" && agent===thread && profile.provider==="codex" && runner==="exec",
        "Project access changed. Refresh before sending.");
    } else if (scope.files==="write") {
      const approval = options.writeApproval;
      check(approval?.taskId===taskId && approval.cwd===project && approval.prompt===prompt,
        "Review and approve the repository, task and exact message for this workspace write.");
      if (approval.remember===true) {
        check(runner==="native","Project trust requires a direct native session.");
        grantId=rememberWrites(db,agent,project,key,scope);
      }
    }
    let model = retry?.model ?? profile.model;
    let {effort,reason} = route;
    if (!retry && scope.config==="personal") {
      const defaults = personalDefaults();
      check(options.expectedPersonal?.model===defaults.model && options.expectedPersonal.effort===defaults.effort,
        "Personal defaults changed. Reload to review the current model and effort.");
      if (!model && defaults.model) { model=defaults.model; reason+=" · Personal model"; }
      if (!effort && defaults.effort) { effort=defaults.effort; reason+=" · Personal effort"; }
    }
    // Preserve a known session pin even if the catalog check fails before
    // submission and the operator resets the thread before retrying.
    const resolvedModel = retry?.resolvedModel ?? (model ? null : session?.model ?? null);
    // A bare read-only "continue" may be queued behind the very first turn.
    const version = context && (context.fields.length || scope.files==="write") ? context.version : null;
    const id=randomUUID();
    insert.run(id,thread,taskId,agent,request,prompt,source,now,profile.provider,model,
      effort,reason,0,route.blocked ? "failed":"queued","",route.blocked || "",JSON.stringify(scope),profile.model,runner,key,controlRevision,grantId,
      version,resolvedModel);
    if (defaultEdits && enabled() && options.useDefaultEdits===true && !retry && !route.blocked &&
        !profile.chat && /^commando$/i.test(profile.name)) {
      preparePlanner(db,id,thread,project,taskId,now);
    }
    if (options.images) db.prepare("INSERT INTO chat_images VALUES(?,?)").run(id,JSON.stringify(options.images));
    if (shared && retry) db.prepare("INSERT INTO chat_images SELECT ?,payload FROM chat_images WHERE turnId=?").run(id,retry.id);
    if (access?.revision) db.prepare("UPDATE turns SET accessRevision=? WHERE id=?").run(access.revision,id);
    if (options.prApproval) {
      check(!cloud && !retry && !assignment && runner==="native" && scope.files==="write" &&
        thread===agent && source==="user" && options.action==="send" && options.project===project &&
        options.taskId===taskId && !request.startsWith("delegate:"),"Use a direct local native write request.");
      // The inserted turn must not count against its own idle check.
      const approval=approvedPR(db,options,prompt,taskId,project,now,id);
      db.prepare("UPDATE turns SET prUpdate=? WHERE id=?").run(JSON.stringify(approval),id);
    }
  }
}

function apply(db, body, now) {
  const {action} = body ?? {};
  if (shared && ["command","cwd","path","shell","argv","device"].some(k=>Object.hasOwn(body,k)))
    throw Error("Use a managed task and approved project.");
  if ((action==="workspace" || action==="cancelWorkspaceReview") && !cloud) {
    const {thread,taskId,project}=body;
    check(typeof taskId==="string" && typeof project==="string" && typeof thread==="string","Select a task.");
    check(typeof body.request==="string" && /^[a-f0-9-]{36}$/.test(body.request),"Invalid workspace request.");
    taskForSend(db,thread,taskId,project);
    authorizeSend(db,taskId,now,body);
    const agent=db.prepare("SELECT profile FROM agents WHERE id=?").get(thread);
    check(agent && effective(db,JSON.parse(agent.profile),thread,thread,"user",taskId).scope.files==="write",
      "Select a direct local workspace write.");
    check(!db.prepare(`SELECT 1 FROM turns WHERE taskId=? AND status IN ('queued','running')`).get(taskId),
      "Finish or stop pending work first.");
    db.prepare("DELETE FROM workspace_locks WHERE expires<=?").run(now);
    check(!db.prepare("SELECT 1 FROM workspace_locks WHERE project=?").get(project),"Workspace operation in progress.");
    // Bind both phases to the server's current approval, including one-off writes.
    body.grant=activeGrant(db,thread,project,accountKey);
    if (body.grant) checkWrite(db,thread,project,body.grant,accountKey(),
      effective(db,JSON.parse(agent.profile),thread,thread,"user",taskId).scope);
    if (action!=="cancelWorkspaceReview") check(!directBusy(db,project),"Wait for direct edits to finish.");
    if (action==="cancelWorkspaceReview") {
      check(typeof body.decision==="string" && db.prepare(`UPDATE resident_branches SET review=NULL
        WHERE taskId=? AND json_extract(review,'$.id')=? AND json_extract(review,'$.review.request')=?`)
        .run(taskId,body.decision,body.request).changes,"Review the current task first.");
      return taskId;
    }
    if (!body.decision) return workspaceAction(db,dataDir,body,now);
    const saved=db.prepare("SELECT review FROM resident_branches WHERE taskId=?").get(taskId);
    check(saved?.review && JSON.parse(saved.review).id===body.decision,"Review the current task first.");
    // Consume before invoking Git. A lost acknowledgement never replays approval.
    db.prepare("UPDATE resident_branches SET review=NULL WHERE taskId=?").run(taskId);
    const expires=now+180000;
    db.prepare("INSERT INTO workspace_locks VALUES(?,?,?)").run(project,taskId,expires);
    return {review:saved.review,profile:agent.profile,expires};
  }
  if (action==="decideCommand" && !cloud) return decideCommand(db,body,now);
  if (action==="limitFolder" && !cloud) {
    const {thread,project,writeGrant}=body;
    check(writeGrant && activeGrant(db,thread,project,accountKey)===writeGrant,"Review the current project grant.");
    check(!db.prepare(`SELECT 1 FROM turns t JOIN tasks k ON t.taskId=k.id
      WHERE k.thread=? AND k.project=? AND t.status IN ('running','queued')`).get(thread,project),
      "Finish or stop pending turns before limiting folder access.");
    db.prepare("INSERT OR IGNORE INTO folder_limits VALUES(?)").run(writeGrant);
    db.prepare(`UPDATE resident_branches SET review=NULL WHERE taskId IN
      (SELECT id FROM tasks WHERE thread=? AND project=?)`).run(thread,project);
    return thread;
  }
  if (action==="revokeWrite" && !cloud) {
    const thread=field(body.thread,"agent",64,true);
    revokeWrites(db,thread,field(body.project,"project",4096,true),field(body.writeGrant,"grant",64,true));
    return thread;
  }
  if (["intervene","renewControl","returnControl","resumeChat"].includes(action)) return changeControl(db,body,now);
  if (action==="folderAccess") {
    const id=field(body.thread,"agent",64,true);
    const row=db.prepare("SELECT * FROM agents WHERE id=?").get(id);
    check(!cloud && row && JSON.parse(row.profile).provider==="codex","Choose a local Codex agent.");
    const agent=resident(row,now);
    const folder=field(body.access?.folder,"project",4096,true);
    check(projectsFor(db,agent).includes(folder) && folder===body.access.folder,"Choose an approved folder.");
    checkProject(db,id,folder,dataDir);
    setAccess(db,agent,body.access,now);
    return id;
  }
  if (action==="addProject" || action==="revokeProject") {
    const thread = field(body.thread,"agent",64,true);
    const row = db.prepare("SELECT * FROM agents WHERE id=?").get(thread);
    check(row && (shared || (!cloud && JSON.parse(row.profile).provider==="codex")),"Projects require a local Codex agent.");
    const folder = field(body.folder,"project",4096,true);
    if (action==="addProject") {
      const agent = resident(row,now);
      if (body.expectedRoute !== undefined) {
        checkRoute(agent,body.expectedRoute);
        verifyPermissions(agent.permissions,body.expectedRoute.permissions);
        check(agent.runner===body.expectedRoute.runner && agent.folder===body.expectedRoute.folder,
          "Project settings changed. Review the profile before approving.");
      }
      if (shared) cloudFolder(folder,cloud,shared);
      const project = grantProject(db,agent,folder,dataDir);
      ensureGeneral(db,thread,project);
    } else {
      revokeWrites(db,thread,folder);
      forgetAccess(db,thread,folder);
      revokeProject(db,thread,folder);
    }
    return thread;
  }
  if (action === "resetNative") {
    const thread = field(body.thread,"agent",64,true);
    const taskId = taskForSend(db,thread,field(body.taskId,"task",64,true),body.project);
    authorizeSend(db,taskId,now,body);
    resetNative(db,taskId,body.revision);
    return taskId;
  }
  if (action==="coordinate" && !cloud) {
    authorizeSend(db,field(body.taskId,"task",64,true),now,body);
    return coordinate(db,body,now,{enqueue,field,check});
  }
  if (action==="assignForge") {
    authorizeSend(db,field(body.taskId,"task",64,true),now,body);
    const route=forgeRoute(db,field(body.thread,"agent",64,true),field(body.project,"project",4096,true));
    return assignForge(db,body,now,route,{enqueue,field,check});
  }
  if (action === "delegate") {
    authorizeSend(db,field(body.taskId,"task",64,true),now,body);
    return delegate(db,body,now,{enqueue,field,check});
  }
  if (action === "rate") {
    const id = field(body.id,"turn",64,true);
    check([1,-1,null].includes(body.rating),"Invalid rating.");
    check(db.prepare("UPDATE turns SET rating=? WHERE id=? AND local=0 AND status='completed'").run(body.rating,id).changes,
      "Choose a completed provider reply.");
    return id;
  }
  if (["reasoning","newTask","organizeTask","checkpoint","remember","editFact","forget","shareMemory","acceptMemory","dismissMemory"].includes(action)) return changeTask(db,body,field);
  if (action === "settings") {
    const {provider,model,cliOnly,maxConcurrent=ceiling(db)} = body.settings ?? {};
    check(["codex","claude"].includes(provider) && typeof cliOnly === "boolean","Invalid CLI settings.");
    check(Number.isInteger(maxConcurrent) && maxConcurrent >= 1 && maxConcurrent <= maxSlots,
      "Choose 1–10 concurrent turns.");
    if (cliOnly) {
      check(!db.prepare("SELECT 1 FROM turns WHERE provider='compatible' AND status IN ('running','queued') LIMIT 1").get(),
        "Stop or finish pending API runs before enabling CLI only.");
      check(!db.prepare("SELECT 1 FROM agents WHERE json_extract(profile,'$.provider')='compatible' AND nextRun IS NOT NULL LIMIT 1").get(),
        "Disable API agent routines before enabling CLI only.");
    }
    db.prepare("INSERT OR REPLACE INTO settings VALUES(1,?,?,?)").run(provider,modelId(model),Number(cliOnly));
    db.prepare(`INSERT INTO host(singleton,maxConcurrent) VALUES(1,?)
      ON CONFLICT(singleton) DO UPDATE SET maxConcurrent=excluded.maxConcurrent`).run(maxConcurrent);
    return "settings";
  }
  if (shared && action==="chatCard") {
    const id=field(body.id,"task",64,true);
    const row=db.prepare(`SELECT k.id FROM tasks k JOIN agents a ON a.id=k.thread
      WHERE k.id=? AND json_extract(a.profile,'$.chat')=1 AND k.archived=0`).get(id);
    check(row,"Chat unavailable.");
    db.prepare("INSERT OR IGNORE INTO chat_cards(taskId) VALUES(?)").run(id);
    if (body.change==="rename") {
      const label=field(body.name,"session name",120,true);
      db.prepare("UPDATE chat_cards SET label=? WHERE taskId=?").run(label,id);
    } else if (body.change==="read") {
      check(Number.isSafeInteger(body.seen) && db.prepare("SELECT 1 FROM turns WHERE taskId=? AND createdAt=? AND status='completed'").get(id,body.seen),"Reply unavailable.");
      db.prepare("UPDATE chat_cards SET seen=max(seen,?) WHERE taskId=?").run(body.seen,id);
    } else {
      check(["close","restore"].includes(body.change),"Unknown chat action.");
      check(body.change!=="close" || !db.prepare("SELECT 1 FROM turns WHERE taskId=? AND status IN ('queued','running')").get(id),"Finish or interrupt this run before closing.");
      db.prepare("UPDATE chat_cards SET closed=? WHERE taskId=?").run(Number(body.change==="close"),id);
    }
    return id;
  }
  if (shared && enabled() && action==="resumeWrite") return resumeWrite(db,body,now);
  if (shared && action==="handoff") {
    taskForSend(db,body.thread,body.taskId,body.project);
    authorizeSend(db,body.taskId,now,body);
    // Link only an empty server catalog entry. Never reinterpret an existing
    // import or change an earlier grant. A failed checkpoint rolls this back.
    if (body.repository!==undefined) {
      const folder=cloudFolder(body.project,cloud,shared);
      const route=binding(db,body.taskId);
      check(enabled() && body.decision==="begin" && body.consent===true && route?.execution==="local" &&
        body.execution==="cloud" && !connection(db,folder),"Confirm this project connection before moving.");
      const repo=approvedRepository(body.repository);
      check(!readdirSync(/* turbopackIgnore: true */ folder).length,"Keep the existing server files in this project. Connect a separate empty project instead.");
      db.prepare("INSERT INTO repository_grants(folder,repository) VALUES(?,?)").run(folder,JSON.stringify(repo));
    }
    return changeTransfer(db,body,now);
  }
  if (shared && action==="disconnectRepository") {
    const folder=cloudFolder(body.project,cloud,shared);
    const repo=connection(db,folder);
    check(repo && repo.id===body.repositoryId,"Check the selected repository.");
    db.prepare("UPDATE repository_grants SET revoked=1 WHERE folder=?").run(folder);
    db.prepare(`UPDATE turns SET cancelled=1,status=CASE WHEN status='queued' THEN 'stopped' ELSE status END
      WHERE status IN ('queued','running') AND taskId IN (SELECT id FROM tasks WHERE project=?)`).run(folder);
    return folder;
  }
  if (shared && enabled() && action==="chooseHost") {
    const {thread,taskId,project,execution,routeRevision}=body;
    check(typeof taskId==="string" && taskForSend(db,thread,taskId,project)===taskId &&
      db.prepare("SELECT 1 FROM agents WHERE id=?").get(thread),"Choose a direct task.");
    authorizeSend(db,taskId,now,body);
    check(!locked(db,binding(db,taskId).projectId),"Finish or cancel the project handoff first.");
    check(!db.prepare("SELECT 1 FROM turns WHERE taskId=?").get(taskId),
      "Save a checkpoint and review the workspace before moving this conversation.");
    check(["local","cloud"].includes(execution),"Choose Local or Cloud.");
    const target=preference(db,execution);
    check(db.prepare("UPDATE task_routes SET execution=?,device=?,revision=revision+1 WHERE taskId=? AND revision=?")
      .run(target.execution,target.device,taskId,routeRevision).changes,"Location changed. Refresh the task.");
    checkBinding(db,taskId,{execution});
    return taskId;
  }
  if (shared && action==="chat") {
    const provider=body.provider;
    check(["codex","claude"].includes(provider),"Choose a chat provider.");
    const number=db.prepare("SELECT count(*) AS n FROM agents WHERE json_extract(profile,'$.chat')=1").get().n+1;
    const id=apply(db,{action:"create",execution:body.execution,profile:{name:(provider==="codex" ? "Codex" : "Claude Code")+" · Chat "+number,
      folder:body.project,provider,model:"",memory:"",instructions:"",routine:"",intervalMinutes:0}},now);
    db.prepare("UPDATE agents SET profile=json_set(profile,'$.chat',json('true')) WHERE id=?").run(id);
    if (body.review===true) check(body.prompt,"Describe a task to review.");
    if (body.prompt) {
      const task=db.prepare("SELECT id,reasoning FROM tasks WHERE thread=? AND general=1").get(id);
      const useDefaultEdits=body.useDefaultEdits===true;
      check(!useDefaultEdits || (defaultEdits && provider==="codex" && !body.review),"Check the project edit setting.");
      apply(db,{action:"send",thread:id,taskId:task.id,project:body.project,prompt:body.prompt,requestId:randomUUID(),
        useDefaultEdits,permissions:useDefaultEdits ? {...restricted,files:"write"} : restricted,runner:"exec",reasoning:task.reasoning,expectedRoutes:[{id,provider,model:""}]},now);
      if (body.review===true) {
        const builder=db.prepare("SELECT id FROM turns WHERE taskId=? AND local=0 AND status='queued'").get(task.id);
        check(builder,"Choose a task that requires an agent response.");
        db.prepare("INSERT INTO chat_reviews VALUES(?,?)").run(builder.id,body.project);
      }
    }
    return id;
  }
  if (action === "create" || action === "edit") {
    const id = action === "create" ? randomUUID() : field(body.id,"agent",64,true);
    const row = db.prepare("SELECT * FROM agents WHERE id=?").get(id);
    check(action === "create" || row,"Agent not found.");
    const prev = row && resident(row,now);
    if (prev && body.expectedRoute !== undefined) checkRoute(prev,body.expectedRoute);
    const next = profile(body.profile,id,prev?.dailyLimit);
    if (shared && prev) check(next.folder===prev.folder,"Switch projects in the chat instead.");
    if (shared && enabled() && !prev) check(["local","cloud"].includes(body.execution),"Choose Local or Cloud before creating this agent.");
    if (shared) Object.assign(next,prev ? {execution:prev.execution ?? "cloud",device:prev.device ?? "cloud"} : preference(db,body.execution));
    if (prev?.chat) next.chat=true;
    if (!cloud && next.provider==="codex") validatePrimary(db,id,next.folder,dataDir);
    if (prev) {
      if (body.expectedRoute?.folder !== undefined) {
        check(prev.folder===body.expectedRoute.folder,"Primary project changed. Reload the profile.");
      }
      verifyPermissions(prev.permissions,body.expectedRoute?.permissions);
      check((body.expectedRoute?.runner ?? "exec")===prev.runner,"Session runner changed. Reload the profile.");
      if (prev.runner!==next.runner || JSON.stringify(prev.permissions)!==JSON.stringify(next.permissions)) {
        db.prepare(`UPDATE native_sessions SET state='blocked',revision=revision+1
          WHERE state='ready' AND taskId IN (SELECT id FROM tasks WHERE thread=?)`).run(id);
        // Revocation survives a later re-grant, even while paused.
        db.prepare(`UPDATE turns SET cancelled=1,
          status=CASE WHEN status='queued' THEN 'stopped' ELSE status END,
          activity='Permissions changed'
          WHERE agent=? AND thread=agent AND source='user' AND status IN ('queued','running')
          AND (runner='native' OR taskId NOT IN (SELECT childTaskId FROM delegations))`).run(id);
      }
    }
    check(next.provider !== "compatible" || !settings(db).cliOnly,
      "CLI only is enabled. Choose Codex or Claude Code.");
    if (prev && (prev.provider !== next.provider || prev.model !== next.model || prev.folder !== next.folder)) {
      check(!db.prepare("SELECT 1 FROM turns WHERE agent=? AND status='queued'").get(id),
        "Stop queued turns before changing the provider, model or folder.");
    }
    const moved = prev && prev.folder !== next.folder;
    const rooms = moved ? db.prepare(`SELECT r.id FROM rooms r,json_each(r.members) j WHERE j.value=?`).all(id) : [];
    if (moved) {
      const pending = db.prepare("SELECT 1 FROM turns WHERE thread=? AND status IN ('queued','running') LIMIT 1");
      check(!pending.get(id) && !hasPendingDelegation(db,id) && !rooms.some(room=>pending.get(room.id)),
        "Finish or stop pending direct, delegated and group turns before switching projects.");
    }
    if (prev && (moved || prev.provider!==next.provider || prev.runner!==next.runner ||
        JSON.stringify(prev.permissions)!==JSON.stringify(next.permissions))) {
      for (const project of projectsFor(db,prev)) revokeWrites(db,id,project);
    }
    if (prev && (moved || prev.provider!==next.provider)) {
      invalidateSessions(db,id,prev.folder,now);
      for (const project of projectsFor(db,prev)) forgetAccess(db,id,project);
      for (const extra of projectsFor(db,prev).slice(1)) revokeProject(db,id,extra);
      db.prepare(`UPDATE native_sessions SET state='blocked',revision=revision+1 WHERE state='ready'
        AND taskId IN (SELECT id FROM tasks WHERE thread=?)`).run(id);
    }
    const due = !next.intervalMinutes ? null :
      prev && prev.intervalMinutes === next.intervalMinutes && prev.routine === next.routine
        ? prev.nextRun : now + next.intervalMinutes * 60_000;
    db.prepare(`INSERT INTO agents(id,profile,nextRun) VALUES(?,?,?)
      ON CONFLICT(id) DO UPDATE SET profile=excluded.profile,nextRun=excluded.nextRun`).run(id, JSON.stringify(next),due);
    if (!prev || moved) ensureGeneral(db,id);
    if (shared && !prev && next.execution==="local") checkBinding(db,taskForSend(db,id),body);
    for (const room of rooms) ensureGeneral(db,room.id);
    if (prev && (prev.intervalMinutes !== next.intervalMinutes || prev.routine !== next.routine)) {
      db.prepare("UPDATE turns SET status='stopped' WHERE agent=? AND source='routine' AND status='queued'").run(id);
    }
    return id;
  }
  if (action === "group") {
    const {members} = body;
    check(Array.isArray(members) && members.length >= 2 && members.length <= 8 && new Set(members).size === members.length,
      "Choose 2–8 distinct members.");
    for (const agent of members) {
      check(typeof agent === "string" && db.prepare("SELECT 1 FROM agents WHERE id=?").get(agent),"Unknown group member.");
    }
    const id = randomUUID();
    db.prepare("INSERT INTO rooms VALUES(?,?,?)").run(id,field(body.name,"group name",64,true),JSON.stringify(members));
    ensureGeneral(db,id);
    return id;
  }
  if (action === "send") {
    const thread = field(body.thread,"thread",64,true);
    const prompt = field(body.prompt,"message",null,true);
    check(typeof body.requestId === "string" && /^[\w-]{8,100}$/.test(body.requestId),"Missing or invalid request ID.");
    const room = db.prepare("SELECT members FROM rooms WHERE id=?").get(thread);
    const taskId = body.taskId===undefined ? undefined : field(body.taskId,"task",64,true);
    if (body.independent===true) {
      // The request UUID doubles as the proposed task ID so review can bind
      // to this exact new task before any database changes are committed.
      const id=body.requestId;
      check(!room && taskId && !body.alongside && !body.images && !body.prApproval &&
        /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id) &&
        !isContinuation(prompt) && !routePrompt({provider:"codex"},prompt).local &&
        !db.prepare("SELECT 1 FROM delegations WHERE childTaskId=?").get(taskId),
        "Start independent work from a direct task with a standalone message.");
      taskForSend(db,thread,taskId,body.project);
      authorizeSend(db,taskId,now,body);
      if (shared) checkBinding(db,taskId,body);
      const prior=db.prepare("SELECT i.parent,t.prompt FROM independent_tasks i JOIN turns t ON t.taskId=i.task AND t.request=i.task WHERE i.task=?").get(id);
      if (prior) {
        check(prior.parent===taskId && prior.prompt===prompt,"Request ID was already used.");
        return id;
      }
      const project=projectFor(db,thread,body.project);
      changeTask(db,{action:"newTask",thread,project,title:"Task · "+id.slice(0,8)},field,id);
      if (shared) check(binding(db,id)?.device===binding(db,taskId).device,"Select a separate task on the same host.");
      db.prepare("INSERT INTO independent_tasks VALUES(?,?)").run(id,taskId);
      enqueue(db,thread,[thread],prompt,"user",now,id,id,{...body,taskId:id,project,
        controlRevision:undefined,routeRevision:undefined,reasoning:"auto"});
      return id;
    }
    if (body.alongside===true) {
      check(!room && taskId && !body.images && !body.writeApproval && !body.writeGrant && !body.prApproval &&
        !body.useDefaultEdits && !body.permissions?.mac && body.permissions?.files==="read" &&
        !db.prepare("SELECT 1 FROM delegations WHERE childTaskId=?").get(taskId),
        "Ask a text question from a direct task with read-only access.");
      taskForSend(db,thread,taskId,body.project);
      authorizeSend(db,taskId,now,body);
      if (shared) checkBinding(db,taskId,body);
      const prior=db.prepare(`SELECT q.task,q.parent,t.prompt FROM side_questions q JOIN turns t
        ON t.taskId=q.task AND t.request=q.request WHERE q.request=?`).get(body.requestId);
      if (prior) {
        check(prior.parent===taskId && prior.prompt===prompt,"Request ID was already used.");
        return prior.task;
      }
      const project=projectFor(db,thread,body.project);
      const {task}=taskContext(db,{thread,taskId,project});
      const active=db.prepare("SELECT activity FROM turns WHERE taskId=? AND status='running'").get(taskId);
      const objective=["Read-only question. Snapshot at "+new Date(now).toISOString()+
        ". The parent worktree is separate. Do not assume pending changes are complete.",
        task.title,active?.activity?.slice(-200),task.objective.slice(0,350),task.progress.slice(0,400),
        task.decisions.slice(0,300),task.latestAnswer.slice(0,450)].filter(Boolean).join("\n").slice(0,2000);
      const id=changeTask(db,{action:"newTask",thread,project,title:"Question · "+randomUUID().slice(0,8),objective},field);
      if (shared) check(binding(db,id)?.device===binding(db,taskId).device,"Select a separate task on the same host.");
      db.prepare("INSERT INTO side_questions VALUES(?,?,?)").run(id,taskId,body.requestId);
      check(!isContinuation(prompt) && !routePrompt({provider:"codex"},prompt).local,"Ask a standalone question.");
      enqueue(db,thread,[thread],prompt,"user",now,body.requestId,id,{
        action:"send",taskId:id,project,permissions:restricted,runner:"exec",reasoning:"auto",
        expectedRoutes:body.expectedRoutes,execution:body.execution,accessRevision:body.accessRevision
      });
      return id;
    }
    if (shared && /^\/git(?:\s|$)/i.test(prompt)) {
      check(!room && taskId && body.execution==="cloud" && Number.isSafeInteger(body.routeRevision) &&
        !body.images && !body.review && body.project,"Send a Git command alone in a connected Cloud chat.");
      taskForSend(db,thread,taskId,body.project);
      const revision=authorizeSend(db,taskId,now,body);
      checkBinding(db,taskId,body);
      const prior=db.prepare("SELECT taskId,prompt FROM turns WHERE request=?").get(body.requestId);
      if (prior) {
        check(prior.taskId===taskId && prior.prompt===prompt,"Request ID was already used.");
        return thread;
      }
      const id=randomUUID();
      db.prepare("INSERT INTO turns(id,thread,taskId,agent,request,prompt,source,createdAt,local,status,answer,controllerRevision) VALUES(?,?,?,?,?,?,'user',?,1,'completed',?,?)")
        .run(id,thread,taskId,thread,body.requestId,prompt,now,"GitHub delivery in progress. See Deliver changes.",revision);
      chatDelivery(db,{...body,thread,taskId,prompt},now,id);
      return thread;
    }
    enqueue(db,thread,room ? JSON.parse(room.members) : [thread],prompt,room ? "group" : "user",now,body.requestId,taskId,body);
    return thread;
  }
  if (action === "pause" || action === "resume") {
    const id = field(body.id,"agent",64,true);
    check(db.prepare("UPDATE agents SET paused=? WHERE id=?").run(Number(action === "pause"),id).changes,"Agent not found.");
    return id;
  }
  if (action === "stop" || action === "retry") {
    const t = db.prepare("SELECT * FROM turns WHERE id=?").get(field(body.id,"turn",64,true));
    check(t,"Turn not found.");
    if (action === "retry") {
      check(!shared || !cloudAssignment(db,t.id),"Send a new request to Commando to retry this handoff.");
      check(!planStep(db,t.id),"Plan attempts cannot be retried. Review a new plan in a new task.");
      authorizeSend(db,t.taskId,now,body);
      check(["failed","stopped"].includes(t.status),"Only stopped or failed turns can be retried.");
      // Suppress duplicate retries in flight. A completed retry must not make
      // the original turn's Retry button silently stop working forever.
      const prefix = "retry:" + t.id + ":";
      if (!db.prepare("SELECT 1 FROM turns WHERE request GLOB ? AND status IN ('queued','running')").get(prefix+"*")) {
        const request = prefix + randomUUID();
        // Propagate only the server-recorded attempt, never a later follow-up.
        db.prepare(`INSERT INTO side_retries(request,task)
          SELECT ?,task FROM side_attempts WHERE task=? AND request=?`).run(request,t.taskId,t.request);
        enqueue(db,t.thread,[t.agent],t.prompt,t.source,now,request,t.taskId,body,t);
        linkRetry(db,t,request);
      }
    } else {
      check(["queued","running","stopped"].includes(t.status),"Turn is no longer active.");
      db.prepare(`UPDATE turns SET cancelled=1,
        status=CASE WHEN status='queued' THEN 'stopped' ELSE status END,
        activity=CASE WHEN status='running' THEN 'Stopping…' ELSE '' END WHERE id=?`).run(t.id);
    }
    return t.thread;
  }
  throw new Error("Unknown action.");
}

export function mutate(body) {
  const db = open();
  try {
    const result=transaction(db, () => {
      if (!shared || !["chat","create"].includes(body.action) || body.requestId===undefined)
        return apply(db,body,Date.now());
      const key=field(body.requestId,"request",100,true);
      const fingerprint=createHash("sha256").update(JSON.stringify(body)).digest("hex");
      const prior=db.prepare("SELECT * FROM creation_requests WHERE request=?").get(key);
      if (prior) {
        check(prior.fingerprint===fingerprint,"Request ID was already used.");
        return prior.thread;
      }
      const thread=apply(db,body,Date.now());
      db.prepare("INSERT INTO creation_requests VALUES(?,?,?)").run(key,fingerprint,thread);
      return thread;
    });
    if (body.action!=="workspace" || !body.decision) return result;
    try {
      const deadline=JSON.parse(result.review).expires;
      const recheck=()=>{
        const now=Date.now();
        taskForSend(db,body.thread,body.taskId,body.project);
        authorizeSend(db,body.taskId,now,body);
        check(activeGrant(db,body.thread,body.project,accountKey)===body.grant,"Workspace approval changed. Review again.");
        check(now<deadline && db.prepare(`SELECT 1 FROM workspace_locks l JOIN agents a ON a.id=?
          WHERE l.taskId=? AND l.project=? AND l.expires=? AND a.profile=?`)
          .get(body.thread,body.taskId,body.project,result.expires,result.profile),"Workspace approval changed. Review again.");
      };
      workspaceAction(db,dataDir,body,Date.now(),undefined,result.review,recheck);
      transaction(db,()=>finishCleanup(db,body.taskId,dataDir));
      return body.taskId;
    } finally {
      db.prepare("DELETE FROM workspace_locks WHERE taskId=? AND expires=?").run(body.taskId,result.expires);
    }
  } finally {
    db.close();
  }
}

function pending(db) {
  return !!db.prepare(`${dispatchable} SELECT 1 FROM agents WHERE paused=0 AND nextRun IS NOT NULL
    UNION ALL SELECT 1 FROM turns WHERE status='running'
    UNION ALL SELECT 1 FROM eligible t JOIN agents a ON a.id=t.agent WHERE a.paused=0 LIMIT 1`).get(Date.now());
}

// Reserve startup across server processes before spawning. The worker itself
// still needs the exclusive lease, including when started by a supervisor.
export function needsWorker({reserve=false}={}) {
  if (hostInfo().outbound) return false;
  const db = open();
  try {
    return transaction(db, () => {
      const seen = db.prepare("SELECT seen FROM worker").get()?.seen ?? 0;
      const now = Date.now();
      if (seen > now - leaseMs || !pending(db)) return false;
      if (!reserve) return true;
      return !!db.prepare(`INSERT INTO host(singleton,lastLaunch) VALUES(1,?)
        ON CONFLICT(singleton) DO UPDATE SET lastLaunch=excluded.lastLaunch WHERE lastLaunch<=?`)
        .run(now,now-5000).changes;
    },!reserve);
  } finally {
    db.close();
  }
}

function acquire(db, owner, now) {
  if (!db.prepare(`INSERT INTO worker VALUES(1,?,?)
      ON CONFLICT(singleton) DO UPDATE SET owner=excluded.owner,seen=excluded.seen WHERE seen<=?`)
    .run(owner,now,now-leaseMs).changes) return false;
  db.exec("INSERT OR IGNORE INTO host(singleton) VALUES(1); UPDATE host SET memoryLimited=0");
  if (shared) {
    for (const turn of runningOn(db,"cloud")) interrupt(db,turn);
    return true;
  }
  db.exec("DELETE FROM command_reviews");
  for (const turn of db.prepare("SELECT taskId,permissions,runner FROM turns WHERE status='running'").all()) {
    if (turn.runner==="native") blockNative(db,turn.taskId);
    if (savedScope(turn).files==="write") finishWorktree(db,turn.taskId,"interrupted","");
  }
  // Never automatically replay a provider call whose effects are unknown.
  db.prepare(`UPDATE turns SET activity='',status=CASE WHEN cancelled THEN 'stopped' ELSE 'failed' END,
    error=CASE WHEN cancelled THEN '' ELSE 'Worker interrupted. Check the workspace before retrying.' END
    WHERE status='running'`).run();
  return true;
}

function schedule(db, now) {
  for (const row of db.prepare("SELECT * FROM agents WHERE paused=0 AND nextRun<=?").all(now)) {
    if (shared) {
      const route=binding(db,taskForSend(db,row.id));
      if (locked(db,route.projectId)) continue;
      try { checkBinding(db,taskForSend(db,row.id),{}); repositoryFor(db,JSON.parse(row.profile).folder); }
      catch { continue; }
    }
    const agent = resident(row,now);
    const interval = agent.intervalMinutes * 60_000;
    // Coalesce missed ticks into one job, keep the original cadence and never build a backlog.
    const due = agent.nextRun + (Math.floor((now-agent.nextRun)/interval)+1)*interval;
    db.prepare("UPDATE agents SET nextRun=? WHERE id=?").run(due,agent.id);
    if ((agent.dailyLimit != null && agent.runsToday >= agent.dailyLimit) || db.prepare(`SELECT 1 FROM turns WHERE agent=?
        AND source='routine' AND status IN ('queued','running')`).get(agent.id)) continue;
    if (!db.prepare("SELECT 1 FROM workspace_locks WHERE project=? AND expires>?").get(agent.folder,now))
      enqueue(db,agent.id,[agent.id],agent.routine,"routine",now);
  }
}

// Cloud edits lock one project while the turn runs. Local edits use task trees.
// Keep follow-ups ordered. Classic direct tasks have private histories too,
// but only overlap writes where the shared workspace lock permits isolation.
function cloudQuestion(question,other) {
  if (!shared) return "0";
  return `(${question}.thread=${question}.agent AND ${question}.taskId<>${other}.taskId
    AND json_extract(${question}.permissions,'$.files')='read'
    AND EXISTS (SELECT 1 FROM side_attempts q JOIN turn_routes x ON x.turnId=${question}.id
      JOIN turn_routes y ON y.turnId=${other}.id
      WHERE q.task=${question}.taskId AND q.request=${question}.request
        AND x.execution='cloud' AND y.execution='cloud')
    AND ${other}.source='user'
    AND NOT EXISTS (SELECT 1 FROM delegations d WHERE d.childTaskId=${other}.taskId)
    AND (${other}.thread=${other}.agent OR EXISTS(
      SELECT 1 FROM cloud_forge f WHERE f.implementation=${other}.id)))`;
}

function conflicts(other) {
  return `(${other}.taskId=t.taskId OR (
    (${other}.runner!='native' OR t.runner!='native')
    AND NOT ${cloudQuestion("t",other)} AND NOT ${cloudQuestion(other,"t")} AND NOT (
      t.thread=t.agent AND ${other}.thread=${other}.agent
      AND t.source='user' AND ${other}.source='user'
      AND NOT EXISTS (SELECT 1 FROM delegations d WHERE d.childTaskId IN (t.taskId,${other}.taskId))
      AND (${Number(!!shared)} OR (json_extract(t.permissions,'$.files')='read'
        AND json_extract(${other}.permissions,'$.files')='read')
        OR (EXISTS(SELECT 1 FROM side_attempts q WHERE q.task=t.taskId AND q.request=t.request)
          AND ${other}.runner='native' AND coalesce(json_extract(${other}.permissions,'$.direct'),0)=0)
        OR (EXISTS(SELECT 1 FROM side_attempts q WHERE q.task=${other}.taskId AND q.request=${other}.request)
          AND t.runner='native' AND coalesce(json_extract(t.permissions,'$.direct'),0)=0))
    )))`;
}
function candidate(db, now, host={device:"cloud"}) {
  return db.prepare(`${dispatchable} SELECT t.id AS job,t.taskId,t.thread,t.agent,t.provider,t.model,t.prompt,t.effort,t.source,t.permissions,t.profileModel,t.runner,t.accountKey,t.writeGrant,t.routeContext,t.accessRevision,a.* FROM eligible t JOIN agents a ON t.agent=a.id
    WHERE a.paused=0 ${shared ? eligibleHost : ""}
    ${shared && !host.repositories && host.device==="cloud" ? "AND NOT EXISTS (SELECT 1 FROM tasks k JOIN repository_grants g ON g.folder=k.project WHERE k.id=t.taskId)" : ""}
    AND NOT EXISTS (
      SELECT 1 FROM turns r JOIN tasks live ON live.id=r.taskId JOIN tasks next ON next.id=t.taskId
      WHERE r.status='running' AND ? AND (json_extract(r.permissions,'$.files')='write'
        OR json_extract(t.permissions,'$.files')='write')
        AND (live.project=next.project OR r.thread<>r.agent OR t.thread<>t.agent)
        ${shared ? `AND NOT (${cloudQuestion("t","r")} AND (
          live.project<>next.project OR ${Number(!!host.snapshotQuestions)}
          OR EXISTS(SELECT 1 FROM repository_grants g WHERE g.folder=next.project)))
        AND NOT (live.project<>next.project AND ${cloudQuestion("r","t")})
        AND NOT (r.taskId<>t.taskId AND ((r.agent=r.thread AND t.agent=t.thread) OR ${cloudQuestion("r","t")})
          AND EXISTS (SELECT 1 FROM repository_grants g JOIN turn_routes x ON x.turnId=t.id
            JOIN turn_routes y ON y.turnId=r.id WHERE g.folder=next.project AND x.execution='cloud' AND y.execution='cloud'))` : ""})
    AND (a.runDay IS NOT ? OR json_extract(a.profile,'$.dailyLimit') IS NULL
      OR a.attempts < json_extract(a.profile,'$.dailyLimit'))
    AND NOT EXISTS (SELECT 1 FROM providerLimits l WHERE l.provider=t.provider AND l.untilMs>?)
    AND NOT EXISTS (SELECT 1 FROM turns r WHERE r.status='running' AND r.agent=t.agent
      AND ${conflicts("r")})
    AND NOT EXISTS (SELECT 1 FROM turns r WHERE r.thread=t.thread AND r.status='running'
                    AND ${conflicts("r")})
    AND NOT EXISTS (SELECT 1 FROM eligible p WHERE p.thread=t.thread AND p.position<t.position
                    ${shared && enabled() ? `AND NOT (p.thread=p.agent AND t.thread=t.agent
                      AND p.source='user' AND t.source='user' AND EXISTS (
                        SELECT 1 FROM turn_routes prev JOIN turn_routes curr ON curr.turnId=t.id
                        WHERE prev.turnId=p.id AND prev.device<>curr.device AND prev.projectId<>curr.projectId))` : ""}
                    AND ${conflicts("p")})
    ORDER BY CASE WHEN t.createdAt>? AND EXISTS(
      SELECT 1 FROM side_attempts q WHERE q.task=t.taskId AND q.request=t.request) THEN 0
      WHEN t.createdAt<=? THEN -1 ELSE 1 END,t.position LIMIT 1`).get(now,...(shared ? [host.device,JSON.stringify(host.capabilities ?? [])] : []),Number(!!shared),day(now),now,now-30000,now-30000);
}

function bindProject(db,agent,row) {
  if (row.thread!==row.agent && !row.implementation) return;
  const task = db.prepare("SELECT project FROM tasks WHERE id=? AND thread=?").get(row.taskId,row.thread);
  check(task,"Task unavailable in this project.");
  row.project = projectFor(db,row.thread,task.project);
  if (row.project!==agent.folder) {
    check((shared || (!cloud && agent.provider==="codex")) && row.source==="user","Project requires direct local Codex access.");
    agent.folder = row.project;
    agent.memory = "";
    agent.routine = "";
  }
}

function verifyLaunch(db,agent,row) {
  bindProject(db,agent,row);
  if (shared) cloudFolder(agent.folder,cloud,shared);
  if (!cloud && agent.provider==="codex") checkProject(db,row.agent,agent.folder,dataDir);
  const step=planStep(db,row.job ?? row.id);
  if (step) check(!cloud && row.project===step.project && step.route.id===row.agent &&
    step.route.provider===row.provider && step.route.model===row.model && step.route.name===agent.name &&
    step.route.instructions===agent.instructions && step.brief===row.prompt &&
    row.runner==="exec" && !row.writeGrant && step.effort===row.effort,
    "Reviewed specialist or brief changed. Request a new plan.");
  if (row.routeContext!=null) {
    check(continuationContext(db,row.taskId).version===row.routeContext,
      "Task context changed. Review the follow-up before sending.");
  }
  const scope = savedScope(row);
  const expected = effective(db,agent,row.implementation ? row.agent : row.thread,row.agent,row.source,row.taskId,scope.files==="write");
  if (db.prepare(`SELECT 1 FROM side_attempts q JOIN turns t ON t.taskId=q.task AND t.request=q.request
      WHERE t.id=?`).get(row.job ?? row.id)) Object.assign(expected,{scope:restricted,runner:"exec"});
  check((expected.access?.revision ?? 0)===row.accessRevision,"Folder permissions changed.");
  if (expected.access?.revision) agent.accessPolicy=expected.access;
  if (expected.assignment) check((row.writeGrant ?? null)===expected.assignment.writeGrant,"Forge approval changed.");
  if (scope.mac) {
    check(!cloud && !row.writeGrant && !row.prUpdate && !expected.assignment && row.thread===row.agent &&
      row.source==="user" && expected.runner==="native","Mac access requires a reviewed direct message.");
    expected.scope.mac=macPermissions(scope.mac).id;
    if (scope.desktop) expected.scope.desktop=desktopProfileFor(scope.desktop).id;
    if (scope.direct) {
      check(!getWorktree(db,row.taskId),"A task worktree already exists. Start a new task.");
      expected.scope.direct=true;
    }
  }
  verifyPermissions(scope,expected.scope);
  check(row.runner===expected.runner,"Session runner changed.");
  if (row.runner==="native") checkNative(db,row.taskId,row.accountKey);
  if (row.writeGrant!=null) checkWrite(db,row.agent,row.project,row.writeGrant,row.accountKey,scope);
  checkServers(scope);
  check(agent.provider===row.provider && agent.model===(row.profileModel ?? row.model) &&
    (agent.model===row.model || (!agent.model && scope.config==="personal")),
    "Queued runtime changed. Review the profile before resubmitting.");
  return scope;
}

function claim(db, now, host) {
  const row = candidate(db,now,host);
  if (!row) return;
  const agent = resident(row,now);
  // Enforce again at claim time, including work queued by an older server.
  if (agent.provider === "compatible" && settings(db).cliOnly) {
    db.prepare("UPDATE turns SET status='failed',error='API blocked by CLI only policy.' WHERE id=?").run(row.job);
    return;
  }
  try {
    const assignment=shared && cloudAssignment(db,row.job);
    if (assignment) {
      check(defaultEdits && enabled() && host.device==="cloud","Cloud handoff is unavailable.");
      if (assignment.implementation===row.job) {
        checkAssignment(db,assignment,row.agent,now);
        row.implementation=assignment;
      } else {
        row.planner=true;
        agent.instructions+="\n"+plannerInstructions;
      }
    }
    agent.permissions = verifyLaunch(db,agent,row);
    if (shared) {
      const repo=repositoryFor(db,agent.folder);
      if (repo) {
        check((row.thread===row.agent || row.implementation) && row.provider!=="compatible","Use a direct CLI task for repository work.");
        row.repository=repo;
      }
    }
    agent.model = row.model;
    agent.runner = row.runner;
    const context = row.source==="user" && isContinuation(row.prompt) ? continuationContext(db,row.taskId) : undefined;
    // Check the original edit request even though planning runs read-only.
    const requested=row.planner ? {...agent,permissions:{...restricted,files:"write"}} : agent;
    const {blocked} = routePrompt(requested,row.prompt,"default",context);
    if (blocked) throw Error(blocked);
  } catch (error) {
    db.prepare("UPDATE turns SET status='failed',error=? WHERE id=?").run(error.message,row.job);
    return;
  }
  if (cloud && !shared && agent.folder !== cloud) {
    db.prepare("UPDATE turns SET status='failed',error='Workspace changed.' WHERE id=?").run(row.job);
    return;
  }
  const context = taskContext(db,row);
  if (!context) {
    db.prepare("UPDATE turns SET status='failed',error='Task unavailable in this project.' WHERE id=?").run(row.job);
    return;
  }
  // Controller turns may overtake held prompts. Keep provider history and
  // checkpoint excerpts in execution order even when submission order differs.
  let attempt;
  if (shared) {
    attempt=randomUUID();
    db.prepare("UPDATE turn_routes SET attempt=?,owner=?,protocol=? WHERE turnId=?")
      .run(attempt,host.owner,host.protocol,row.job);
  }
  const turn = db.prepare(`UPDATE turns SET status='running',activity='Starting…',
    dispatchOrder=max(rowid,coalesce((SELECT max(coalesce(dispatchOrder,rowid))+1 FROM turns
      WHERE taskId=? AND status IN ('completed','failed','stopped')),0))
    WHERE id=? RETURNING ${turnFields}`).get(row.taskId,row.job);
  db.prepare("INSERT INTO turn_timing(turn,claimed) VALUES(?,?)").run(turn.id,now);
  if (shared) {
    Object.assign(turn,binding(db,turn.taskId),{attempt});
    if (turn.execution==="local") delete agent.folder;
    if (row.repository) {
      turn.repository=row.repository;
      if (turn.execution==="cloud") {
        turn.workspaceId=workspaceId(db,turn.taskId);
        turn.requireExisting=!!db.prepare("SELECT 1 FROM task_checkouts WHERE taskId=?").get(turn.taskId);
      }
      db.prepare("DELETE FROM checkout_observations WHERE taskId=?").run(turn.taskId);
    }
    if (!row.repository && host.snapshotQuestions && turn.execution==="cloud" &&
        db.prepare(`SELECT 1 FROM side_attempts q JOIN turns t ON t.taskId=q.task AND t.request=q.request
          JOIN tasks k ON k.id=t.taskId JOIN tasks live ON live.project=k.project
          JOIN turns r ON r.taskId=live.id WHERE t.id=? AND r.status='running'
          AND json_extract(r.permissions,'$.files')='write'`).get(turn.id)) turn.snapshotOnly=true;
    if (agent.permissions.files==="write") trackWrite(db,turn);
    const images=db.prepare("SELECT payload FROM chat_images WHERE turnId=?").get(turn.id);
    if (images) turn.images=JSON.parse(images.payload);
  }
  turn.permissions = agent.permissions;
  db.prepare("UPDATE agents SET runDay=?, attempts=? WHERE id=?").run(day(now),++agent.runsToday,agent.id);
  if (row.implementation) return forgeWork(db,row.implementation,agent,turn);
  if (planStep(db,turn.id)) {
    // Never forward checkpoint edits, notes, facts, sibling outputs or task history.
    agent.memory="";
    agent.routine="";
    return {agent,turn,history:[],facts:[],agentNames:{}};
  }
  // Keep whole exchanges. Stop before an unusually large backlog fills a worker payload.
  const history = [];
  let remaining = historyBudget.bytes;
  for (const row of db.prepare(`SELECT id,taskId,thread,agent,status,prompt,answer
    FROM turns WHERE taskId=? AND status='completed' AND local=0
    ORDER BY coalesce(dispatchOrder,rowid) DESC LIMIT ?`).iterate(turn.taskId,historyBudget.turns)) {
    remaining -= Buffer.byteLength(row.prompt) + Buffer.byteLength(row.answer);
    if (remaining<0) break;
    history.unshift(row);
  }
  const agentNames = Object.fromEntries(db.prepare(`SELECT id,json_extract(profile,'$.name') AS name FROM agents
    WHERE id IN (SELECT agent FROM turns WHERE taskId=?)`).all(turn.taskId).map(a=>[a.id,a.name]));
  if (turn.thread !== agent.id) {
    agent.memory = "";
    agent.routine = "";
  }
  const canProposePlan = !cloud && turn.prompt.startsWith(teamRequest) && turn.source==="user" &&
    turn.thread===agent.id && !db.prepare(`SELECT 1 FROM delegations WHERE childTaskId=?
      UNION ALL SELECT 1 FROM lead_plans WHERE parent=? LIMIT 1`).get(turn.taskId,turn.taskId);
  const canProposeForge = !canProposePlan && !cloud && agent.name.toLowerCase()==="commando" && turn.source==="user" &&
    turn.thread===agent.id && !db.prepare(`SELECT 1 FROM delegations WHERE childTaskId=?
      UNION ALL SELECT 1 FROM forge_assignments WHERE parentTaskId=? LIMIT 1`).get(turn.taskId,turn.taskId);
  return {agent,turn,history,agentNames,...context,...(canProposePlan && {canProposePlan:true}),...(canProposeForge && {canProposeForge:true})};
}

// Keep a permission check, a lease and a turn in front of every attempt.
// A failed check may authorize one bounded repair on a trusted project. A
// blocked environment, interrupted call or delivery request never does.
function repair(db,turn,now) {
  const {agent,thread,taskId}=turn;
  const row=db.prepare("SELECT * FROM turns WHERE id=?").get(turn.id);
  const control=sessionControl(db,taskId,now);
  if (row.status!=="failed" || row.prUpdate || !row.writeGrant || row.controllerRevision!==null ||
      row.request.startsWith("repair:") || row.request.startsWith("retry:") ||
      control.state!=="agent" || !db.prepare("SELECT 1 FROM folder_limits WHERE grantId=?").get(row.writeGrant) ||
      db.prepare("SELECT 1 FROM turns WHERE taskId=? AND status IN ('queued','running')").get(taskId)) return;
  const {project}=db.prepare("SELECT project FROM tasks WHERE id=?").get(taskId);
  const current=resident(db.prepare("SELECT * FROM agents WHERE id=?").get(agent),now);
  if (current.paused || (current.dailyLimit!=null && current.runsToday>=current.dailyLimit)) return;
  const request="repair:"+row.id;
  const prompt="Fix only the reported verification failure in the current task. Keep the original goal and restrictions. Do not disable or weaken checks. Report your fix and leave verification to Agent Deck.";
  db.exec("SAVEPOINT repair");
  try {
    enqueue(db,thread,[agent],prompt,"user",now,request,taskId,{
      project,runner:row.runner,permissions:turn.permissions,expectedPersonal:personalDefaults(),
      writeGrant:row.writeGrant,accessRevision:row.accessRevision,controlRevision:control.revision,
    });
    linkRetry(db,row,request);
    db.exec("RELEASE repair");
  } catch {
    // Preserve the original failure if a grant, budget or review changed.
    db.exec("ROLLBACK TO repair; RELEASE repair");
  }
}

async function perform(db, work, controller, runTurn, now, remote, verify) {
  const stored=db.prepare("SELECT prUpdate FROM turns WHERE id=?").get(work.turn.id).prUpdate;
  const approval=stored && JSON.parse(stored);
  let authorizeDelivery, runChecks, verification;
  let checkpoint, dispatched=false;
  const preparation=[];
  const launch = async input=>{
    const {turn,agent} = input;
    const project = agent.folder;
    function checkCurrent() {
      const row = db.prepare(`SELECT t.*,a.profile FROM turns t JOIN agents a ON a.id=t.agent
        WHERE t.id=? AND t.status='running' AND t.cancelled=0`).get(turn.id);
      check(row,"Turn stopped before launch.");
      const current = JSON.parse(row.profile);
      verifyPermissions(verifyLaunch(db,current,row),turn.permissions);
      check(current.folder===project && realpathSync(/* turbopackIgnore: true */ project)===project &&
        row.model===turn.model && row.effort===turn.effort && row.taskId===turn.taskId &&
        row.prompt===turn.prompt, "Workspace or request changed.");
    }
    checkCurrent();
    if (approval) {
      authorizeDelivery=()=>{
        controller.signal.throwIfAborted();
        checkCurrent();
        const control=sessionControl(db,turn.taskId,now());
        check(!cloud && approval.taskId===turn.taskId && approval.project===project &&
          approval.revision===control.revision && control.state!=="expired" && now()<approval.expires,
          "The approved PR request expired or control changed.");
      };
      authorizeDelivery();
      const target=previewPR(db,turn.taskId,project);
      check(["base","branch","repo","tree"].every(key=>target[key]===approval[key]),
        "PR target or task files changed while queued. Review again.");
      input.prNumber=approval.number;
    }
    function notice(text) {
      input.onActivity(text);
      preparation.push(text);
    }
    const plainFolder=turn.permissions.direct || turn.permissions.mac && !getWorktree(db,turn.taskId) &&
      !statSync(/* turbopackIgnore: true */ path.join(project,".git"),{throwIfNoEntry:false});
    if (turn.permissions.files==="write" && !plainFolder) {
      agent.folder = prepareWorktree(db,turn.taskId,project,dataDir,notice,true);
    } else if (turn.source==="user" && getWorktree(db,turn.taskId)) {
      agent.folder = validateWorktree(db,turn.taskId,project,dataDir);
    }
    // Only an approved local source checkout can use a read snapshot.
    // An existing task worktree must keep its edits and original config guards.
    if (!cloud && turn.provider==="codex" && turn.permissions.files==="read" && agent.folder===project) {
      input.readCheckout=true;
    }
    // Recheck after asynchronous CLI capability probes and MCP reads.
    input.verifyLaunch = ()=>{
      if (agent.folder!==project) {
        check(agent.folder===validateWorktree(db,turn.taskId,project,dataDir),"Workspace changed.");
      }
      checkCurrent();
    };
    checkCurrent();
    if (turn.permissions.files==="write" && !plainFolder) {
      const dir=agent.folder;
      const base=getWorktree(db,turn.taskId).base;
      const testing=new Map();
      if (turn.runner==="native") input.onTest=(id,completed,passed,command)=>{
        let tree=null;
        if (typeof id==="string" && id && (!completed || passed)) {
          try {
            input.verifyLaunch();
            const current=capture(dir,base).tree;
            if (!completed) testing.set(id,{tree:current,command});
            else if (testing.get(id)?.tree===current && testing.get(id).command===command) tree=current;
          }
          catch { notice("Unable to verify the tested change set"); }
        }
        if (completed) testing.delete(id);
        db.prepare("UPDATE resident_branches SET tested=? WHERE taskId=?").run(tree,turn.taskId);
      };
      if (agent.accessPolicy?.verify) {
        const initial=await verificationDigest(dir,input.signal).catch(()=>null);
        input.verifyLaunch();
        const previous=db.prepare(`SELECT verification FROM turns WHERE taskId=? AND id!=? AND accessRevision=?
          AND verification IS NOT NULL ORDER BY rowid DESC LIMIT 1`).get(turn.taskId,turn.id,agent.accessPolicy.revision);
        if (previous && JSON.parse(previous.verification).status!=="passed")
          input.previousChecks=JSON.parse(previous.verification);
        runChecks=async()=>{
          input.verifyLaunch();
          const expectedDigest=await verificationDigest(dir,input.signal).catch(()=>null);
          input.verifyLaunch();
          if (initial && initial===expectedDigest && !approval && !input.previousChecks &&
              !/\b(?:test|tests|verify|verification|checks?|build)\b/i.test(turn.prompt)) return;
          const receipt=db.prepare("SELECT tested FROM resident_branches WHERE taskId=?").get(turn.taskId)?.tested;
          db.prepare("UPDATE resident_branches SET tested=NULL WHERE taskId=?").run(turn.taskId);
          notice("Checking task changes in Docker");
          const result=await verify({cwd:dir,expectedDigest,signal:input.signal,internet:agent.accessPolicy.internet,
            onProgress:text=>{ input.verifyLaunch(); input.onActivity(text); }});
          input.signal.throwIfAborted();
          input.verifyLaunch();
          check(["passed","blocked","failed"].includes(result?.status),"No verification result.");
          if (result.status==="passed") {
            check(expectedDigest && expectedDigest===await verificationDigest(dir,input.signal),"Verification inputs changed.");
            input.verifyLaunch();
            // Docker checks never grant delivery rights. Preserve only an
            // independently earned Native receipt for this exact Git tree.
            if (receipt && capture(dir,base).tree===receipt)
              db.prepare("UPDATE resident_branches SET tested=? WHERE taskId=?").run(receipt,turn.taskId);
          }
          return {status:result.status,summary:redactSecrets(result.summary).slice(0,240),
            output:redactSecrets(result.output || "").slice(-6000)};
        };
      }
      notice("Task base "+base.slice(0,12));
      input.runtime=projectNode(dir);
      if (input.runtime) {
        notice("Node "+input.runtime.version);
        await prepareDependencies({dir,project,node:input.runtime.node,signal:input.signal,
          onActivity:notice,verifyLaunch:input.verifyLaunch});
        input.signal.throwIfAborted();
        input.verifyLaunch();
      }
      input.preparation=preparation;
    }
    if (turn.runner==="native") {
      input.personalSkills=!cloud && turn.thread===agent.id && turn.source==="user" && turn.permissions.config==="personal"
        && !db.prepare("SELECT 1 FROM delegations WHERE childTaskId=?").get(turn.taskId);
      input.native = nativeSession(db,dataDir,project,input);
      // Keep a bounded tail local to this attempt, separate from provider
      // history, checkpoints, general activity and outbound worker payloads.
      if (!cloud && turn.thread===agent.id && turn.source==="user") {
        const saveTrace=db.prepare("UPDATE turns SET trace=? WHERE id=? AND status='running' AND cancelled=0");
        let trace="";
        input.onTrace=line=>{
          if (input.signal.aborted) return;
          trace+=(trace ? "\n" : "")+new Date(now()).toISOString().slice(11,19)+" UTC  "+line;
          if (trace.length>16384) trace=trace.slice(trace.indexOf("\n",trace.length-16384)+1);
          saveTrace.run(trace,turn.id);
        };
      }
      if (turn.permissions.desktop) input.requestTool=request=>requestCommand(db,input,request,now,true);
      if (turn.permissions.files==="write" && !turn.permissions.mac) {
        input.folderOnly=!!db.prepare(`SELECT 1 FROM folder_limits l JOIN write_grants g ON l.grantId=g.id
          WHERE g.agent=? AND g.project=?`).get(turn.agent,project);
        if (!input.folderOnly) input.requestCommand=request=>requestCommand(db,input,request,now);
      }
      // Destination and revision come from the claimed task, never the model.
      const revision=input.task.revision;
      input.onCheckpoint=patch=>{
        input.signal.throwIfAborted();
        input.verifyLaunch();
        checkpoint={revision,project,patch};
      };
    }
    db.prepare("UPDATE turn_timing SET launched=? WHERE turn=?").run(now(),turn.id);
    dispatched=true;
    let observed=false;
    input.onAnswer=()=>{
      if (observed || controller.signal.aborted) return;
      observed=true;
      db.prepare("UPDATE turn_timing SET firstAnswer=? WHERE turn=? AND finished IS NULL").run(now(),turn.id);
    };
    const text=await runTurn(input);
    if (!controller.signal.aborted && typeof text==="string" && text.trim())
      db.prepare("UPDATE turn_timing SET answerReady=? WHERE turn=? AND finished IS NULL").run(now(),turn.id);
    return text;
  };
  const outcome = await executeTurn(work,controller,launch,now,activity=>{
    if (!activity.includes("UTC  Still running ·")) db.prepare("UPDATE turn_timing SET firstActivity=? WHERE turn=? AND firstActivity IS NULL").run(now(),work.turn.id);
    db.prepare(`UPDATE turns SET activity=substr(activity || char(10) || ?, -1500)
      WHERE id=? AND status='running' AND cancelled=0`).run(activity,work.turn.id);
  });
  if (runChecks && !outcome.error && !controller.signal.aborted) {
    const started=now();
    try { verification=await runChecks(); }
    catch { verification={status:"blocked",summary:"Could not verify the current worktree. Review folder access and try again.",output:""}; }
    outcome.durationMs+=Math.max(0,now()-started);
    if (verification && !controller.signal.aborted) {
      preparation.push(verification.summary);
      if (verification.status!=="passed") outcome.error=verification.summary;
    }
  }
  if (work.turn.permissions.files==="write" && getWorktree(db,work.turn.taskId)) {
    const active = db.prepare("SELECT cancelled,activity FROM turns WHERE id=? AND status='running'").get(work.turn.id);
    if (!active) return; // Lease takeover already recorded recovery.
    const {cancelled,activity} = active;
    finishWorktree(db,work.turn.taskId,cancelled ? "stopped" : outcome.error ? "failed" : "completed",
      [...preparation,...activity.split("\n").filter(line=>/exit|passed|failed/i.test(line))].join("\n"));
  }
  // A finished model reply alone cannot trigger delivery. A fresh user decision,
  // explicit readiness and test evidence for the final Git tree are all required.
  if (approval && !outcome.error && authorizeDelivery) {
    const marker=/\nDECK_PR_READY$/;
    const {taskId,project}=approval;
    const expires=now()+120000;
    let locked=false;
    const record=()=>db.prepare("UPDATE turns SET prUpdate=? WHERE id=?").run(JSON.stringify(approval),work.turn.id);
    try {
      check(marker.test(outcome.answer),"Agent did not mark the work ready. Review remaining checks.");
      outcome.answer=outcome.answer.replace(marker,"").trim();
      authorizeDelivery();
      transaction(db,()=>{
        db.prepare("DELETE FROM workspace_locks WHERE expires<=?").run(now());
        check(db.prepare("INSERT OR IGNORE INTO workspace_locks VALUES(?,?,?)").run(project,taskId,expires).changes,
          "Another workspace operation is in progress.");
        approval.issue="Delivery interrupted. Check GitHub before retrying.";
        record();
        db.prepare("UPDATE turns SET activity=activity || char(10) || ? WHERE id=?")
          .run("Checking tested changes for PR #"+approval.number,work.turn.id);
      });
      locked=true;
      const recheck=()=>{
        authorizeDelivery();
        check(now()<expires && db.prepare("SELECT 1 FROM workspace_locks WHERE project=? AND taskId=? AND expires=?")
          .get(project,taskId,expires),"Workspace lock expired.");
      };
      const {head}=await updateExistingPR(db,dataDir,approval,recheck,remote);
      approval.head=head;
      delete approval.issue;
      savePullCheck(db,project,approval.repo,approval.branch,{number:approval.number,head},now());
    } catch(error) {
      approval.issue=error.message?.slice(0,400) || "Check GitHub and inspect the worktree before retrying.";
    } finally {
      record();
      if (locked) db.prepare("DELETE FROM workspace_locks WHERE taskId=? AND expires=?").run(taskId,expires);
    }
  }
  transaction(db,()=>{
    if (verification) db.prepare(`UPDATE turns SET verification=? WHERE id=? AND status='running'
      AND cancelled=0`).run(JSON.stringify(verification),work.turn.id);
    // A model reply followed by failing tests is certain. Preserve the native
    // binding for a repair. Never replay an interrupted provider call.
    finish(db,work.turn,outcome,now(),{checkpoint,dispatched:dispatched && !verification});
    if (verification?.status==="failed") repair(db,work.turn,now());
  });
}

function finish(db,turn,{answer,error,durationMs,inputTokens,outputTokens,retryAfterMs},now,{checkpoint,dispatched=true}={}) {
  const result = db.prepare(`UPDATE turns SET status=CASE WHEN cancelled THEN 'stopped' ELSE ? END,
    answer=CASE WHEN cancelled THEN '' ELSE ? END,error=CASE WHEN cancelled THEN '' ELSE ? END,
    durationMs=?,inputTokens=?,outputTokens=?
    WHERE id=? AND status='running' RETURNING status`).get(error ? "failed":"completed",answer,error,durationMs,inputTokens,outputTokens,turn.id);
  if (result) db.prepare("UPDATE turn_timing SET finished=? WHERE turn=?").run(now,turn.id);
  if (result?.status==="completed") {
    db.prepare("INSERT OR IGNORE INTO memory_jobs VALUES(?)").run(turn.id);
  }
  if (dispatched && result && result.status!=="completed" && turn.runner==="native") blockNative(db,turn.taskId);
  // Only the first successful request may seed an empty checkpoint.
  // A stopped prompt and a deliberately cleared objective stay out.
  if (result?.status === "completed") {
    if (shared) db.prepare("UPDATE chat_images SET payload=(SELECT json_group_array(null) FROM json_each(payload)) WHERE turnId=?").run(turn.id);
    if (checkpoint && turn.runner==="native" && turn.thread===turn.agent && turn.source==="user") {
      const {patch,project,revision}=checkpoint;
      const fields=["progress","evidence","decisions","nextActions"].map(key=>patch[key] ?? null);
      const changed = db.prepare(`UPDATE tasks SET progress=coalesce(?,progress),evidence=coalesce(?,evidence),
        decisions=coalesce(?,decisions),nextActions=coalesce(?,nextActions),revision=revision+1
        WHERE id=? AND thread=? AND project=? AND revision=?`)
        .run(...fields,turn.taskId,turn.thread,project,revision).changes;
      db.prepare("UPDATE turns SET activity=substr(activity || char(10) || ?, -1500) WHERE id=?")
        .run(changed ? "Task checkpoint updated" : "Checkpoint changed during run. Kept the newer edit.",turn.id);
    }
    db.prepare(`UPDATE tasks SET objective=?,revision=revision+1
      WHERE id=? AND objective='' AND checkpointEdited=0
        AND NOT EXISTS (SELECT 1 FROM turns WHERE taskId=tasks.id AND id<>? AND status='completed' AND local=0)`).run(turn.prompt.slice(0,2000),turn.taskId,turn.id);
  }
  if (shared && result?.status==="completed") {
    completePlanner(db,turn,answer,now);
    const review=db.prepare("SELECT project FROM chat_reviews WHERE builder=?").get(turn.id);
    if (review) {
      // Revalidate the original route and access. A skipped review must never
      // roll back a completed builder or cause the worker to repeat a run.
      db.exec("SAVEPOINT reviewer");
      try {
        const task=db.prepare("SELECT reasoning FROM tasks WHERE id=?").get(turn.taskId);
        check(!db.prepare("SELECT 1 FROM turns WHERE taskId=? AND id<>?").get(turn.taskId,turn.id),
          "The conversation has moved on.");
        apply(db,{action:"send",thread:turn.thread,taskId:turn.taskId,project:review.project,routeRevision:binding(db,turn.taskId).routeRevision,
          prompt:"Independently review the previous answer against the initial request and the project. Report concrete issues, missing checks, and a verdict. Do not make changes.",
          requestId:"review-"+turn.id,permissions:restricted,runner:"exec",reasoning:task.reasoning,
          expectedRoutes:[{id:turn.agent,provider:turn.provider,model:""}]},now);
      } catch {
        db.exec("ROLLBACK TO reviewer");
        db.prepare("UPDATE turns SET activity='Review skipped. Check the conversation and agent settings.' WHERE id=?").run(turn.id);
      } finally { db.exec("RELEASE reviewer"); }
    }
  }
  if (retryAfterMs != null && result?.status === "failed") {
    const limitedUntil = now + Math.min(7*86_400_000,Math.max(1000,retryAfterMs));
    db.prepare(`INSERT INTO providerLimits VALUES(?,?) ON CONFLICT(provider)
      DO UPDATE SET untilMs=max(untilMs,excluded.untilMs)`).run(turn.provider,limitedUntil);
  }
}

function withQueue(work) {
  if (!shared) throw Error("Shared mode required.");
  const db=open();
  try { return transaction(db,()=>work(db)); }
  finally { db.close(); }
}

export function connectRepository(name,selection) {
  return withQueue(db=>{
    const repo=approvedRepository(selection);
    const folder=createProject(name,[]);
    db.prepare("INSERT INTO repository_grants(folder,repository) VALUES(?,?)").run(folder,JSON.stringify(repo));
    return folder;
  });
}

export const enrollMac=grants=>withQueue(db=>enroll(db,grants));
export const grantMacProject=(device,projectId)=>withQueue(db=>{
  check(enabled() && db.prepare("SELECT 1 FROM logical_projects WHERE projectId=?").get(projectId),"Unknown project.");
  const mac=db.prepare("SELECT grants FROM mac_devices WHERE device=? AND revoked=0").get(device);
  check(mac,"Unknown Mac.");
  const grants=new Set(JSON.parse(mac.grants));
  grants.add(projectId);
  db.prepare("UPDATE mac_devices SET grants=? WHERE device=?").run(JSON.stringify([...grants]),device);
});
export const revokeMac=device=>withQueue(db=>{
  check(db.prepare("UPDATE mac_devices SET digest=NULL,revoked=1 WHERE device=? AND revoked=0").run(device).changes,"Unknown device.");
  expireMac(db,Date.now());
});
export const reconcileWrite=(id,attempt)=>withQueue(db=>{
  check(db.prepare("UPDATE turn_routes SET reconcile=0 WHERE turnId=? AND attempt=? AND reconcile=1").run(id,attempt).changes,
    "Review the interrupted turn and attempt.");
});
export const holds=()=>withQueue(db=>db.prepare("SELECT turnId,attempt,projectId,device FROM turn_routes WHERE reconcile=1").all());

function runningOn(db,device) {
  if (!shared) return db.prepare("SELECT * FROM turns WHERE status='running'").all();
  return db.prepare(`SELECT t.*,r.attempt,r.protocol,r.owner FROM turns t JOIN turn_routes r ON r.turnId=t.id
    WHERE t.status='running' AND r.device=?`).all(device);
}

// A poll acknowledges every job from the previous batch. Never replay
// an unacknowledged launch, even if the response was lost in transit.
function exchange(db,poll,host,now) {
  const {jobs,sequence,owner,availableMemory,pressure}=poll;
  const mac=host.device!=="cloud";
  const reported=new Map(jobs.map(j=>[j.id,j]));
  const active=runningOn(db,host.device);
  for (const turn of active) {
    const job=reported.get(turn.id);
    if (turn.owner && (turn.owner!==owner || (job && turn.protocol===2 && job.attempt!==turn.attempt)))
      throw Error("Stale attempt.");
  }
  const cancel=[],work=[];
  let running=0;
  for (const turn of active) {
    const job=reported.get(turn.id);
    if (!job) {
      if (shared) interrupt(db,turn);
      else finish(db,turn,{answer:"",error:"Worker lost delivery. Check before retrying.",
        durationMs:null,inputTokens:null,outputTokens:null},now);
      continue;
    }
    reported.delete(turn.id);
    if (shared && job.checkout) recordCheckout(db,turn.taskId,job.checkout,now);
    if (shared && job.checkout===null) db.prepare("DELETE FROM checkout_observations WHERE taskId=?").run(turn.taskId);
    if (shared && !mac && turn.protocol===2 && job.progress && !turn.cancelled) {
      const progress=safeProgress(job.progress);
      if (progress) {
        const data=JSON.stringify(progress);
        db.prepare("UPDATE turn_timing SET progress=? WHERE turn=? AND progress IS NOT ?").run(data,turn.id,data);
      }
    }
    if (job.activity && !turn.cancelled)
      db.prepare("UPDATE turns SET activity=? WHERE id=? AND activity<>?").run(job.activity,turn.id,job.activity);
    if (job.result) {
      if (shared && enabled() && (turn.cancelled || job.result.error) && savedScope(turn).files==="write")
        holdWrite(db,turn,job);
      finish(db,turn,job.result,now);
    }
    else {
      running++;
      if (turn.cancelled) cancel.push(turn.id);
    }
  }
  for (const job of reported.values()) if (!job.result) cancel.push(job.id);
  if (shared) expireMac(db,now);
  if (!mac) schedule(db,now);
  const free=ceiling(db)-running;
  const ready=free>0 && (!shared || ((!enabled() || poll.protocol===2) && process.env.DECK_DRAIN!=="1")) &&
    !!candidate(db,now,host);
  const {slots,state}=memoryPolicy({availableMemory,pressure},ready);
  if (!mac) db.prepare("UPDATE host SET memoryLimited=?").run(state);
  let lastBatch=host.lastBatch;
  if (ready && slots>0 && now-lastBatch>=1000) {
    for (let i=0;i<Math.min(free,slots);i++) {
      const item=claim(db,now,{...host,owner,protocol:poll.protocol===2 ? 2 : 1});
      if (!item) break;
      work.push(item);
    }
    if (work.length) lastBatch=now;
  }
  if (mac) db.prepare("UPDATE host_sessions SET lastBatch=? WHERE owner=?").run(lastBatch,owner);
  else db.prepare("INSERT OR REPLACE INTO outbound VALUES(1,?,?,?)").run(owner,sequence,lastBatch);
  const operation=shared ? exchangeOperation(db,poll,host.device,now) : undefined;
  return {sequence,work,cancel,...(operation && {operation})};
}

export function exchangeMac(poll,token,now=Date.now()) {
  if (!shared || !enabled()) return;
  return withQueue(db=>{
    const host=macSession(db,poll,token,now);
    if (!host) return;
    expireMac(db,now);
    return exchange(db,poll,host,now);
  });
}

export function exchangeWorker(poll, now=Date.now()) {
  const {owner,sequence,jobs,workspace,projectsRoot}=poll;
  if (!hostInfo().outbound || projectsRoot !== shared || workspace !== cloud || realpathSync(process.env.DECK_WORKSPACE) !== cloud) return;
  const db = open();
  try {
    // Process previous completions outside the outbound delivery transaction.
    processLearning(db);
    return transaction(db,()=>{
      const lease = db.prepare("SELECT * FROM worker").get();
      const previous = db.prepare("SELECT * FROM outbound").get();
      if (previous?.owner === owner) {
        if (lease?.owner !== owner || lease.seen <= now-leaseMs || sequence <= previous.sequence) return;
        db.prepare("UPDATE worker SET seen=?").run(now);
      } else {
        if (jobs.length || !acquire(db,owner,now)) return;
      }
      return exchange(db,poll,{device:"cloud",snapshotQuestions:poll.snapshotQuestions===true,repositories:poll.repositories===true,lastBatch:previous?.lastBatch ?? 0},now);
    });
  } finally { db.close(); }
}

// Preserve legacy host.memoryLimited values 0/1 for normal and low byte
// budgets. Store macOS warning/critical levels separately as 2/4.
function memoryPolicy({availableMemory,pressure},ready) {
  if (pressure==="critical") return {slots:0,state:4};
  if (pressure==="elevated") return {slots:ready ? 1 : 0,state:2};
  const slots = ready ? Math.min(2,Math.max(0,Math.floor((availableMemory/MiB-512)/256))) : 0;
  return {slots,state:Number(ready && !slots)};
}

function processLearning(db) {
  try {
    if (db.prepare("SELECT 1 FROM memory_jobs LIMIT 1").get()) transaction(db,()=>learnPending(db));
  } catch {
    console.warn("Memory extraction deferred until the next worker pass.");
  }
}

// Injection points let tests run an actual worker against a temporary DB without paid calls.
export async function runWorker(runTurn, {idleExit=false, signal, tickMs=1000, now=Date.now, availableMemory=hostMemory, remote, verify=verifyWorkspace}={}) {
  if (hostInfo().outbound) throw new Error("Outbound mode requires the supervised resident-outbound.mjs worker.");
  const db = open();
  const owner = randomUUID();
  const active = new Map();
  let lastBusy = now(), failure;
  try {
    if (!transaction(db,()=>acquire(db,owner,now()))) return false;
    while (!signal?.aborted && !failure) {
      const time = now();
      const alive = transaction(db, () => {
        if (!db.prepare("UPDATE worker SET seen=? WHERE owner=?").run(time,owner).changes) return false;
        schedule(db,time);
        if (idleExit && !active.size && !pending(db)) {
          if (time-lastBusy >= 60_000) {
            db.prepare("DELETE FROM worker WHERE owner=?").run(owner);
            return false;
          }
        } else lastBusy = time;
        return true;
      });
      if (!alive) break;
      for (const [id,job] of active) {
        if (db.prepare("SELECT cancelled FROM turns WHERE id=?").get(id)?.cancelled) job.controller.abort();
      }
      // Sample outside the SQLite write lock. Leave 512 MiB headroom
      // and budget 256 MiB per new launch, at most two per heartbeat.
      const ready = active.size < ceiling(db) && !!candidate(db,time);
      const sample = ready || active.size ? memorySample(availableMemory()) : {};
      const {slots,state} = memoryPolicy(sample,ready);
      db.prepare(`UPDATE host SET memoryLimited=? WHERE memoryLimited<>?
        AND EXISTS (SELECT 1 FROM worker WHERE owner=?)`).run(state,state,owner);
      for (let n=0; n<slots; n++) {
        const work = transaction(db, () => {
          if (active.size < ceiling(db) && db.prepare("SELECT 1 FROM worker WHERE owner=?").get(owner)) {
            return claim(db,now());
          }
        });
        if (!work) break;
        const controller = new AbortController();
        const task = perform(db,work,controller,runTurn,now,remote,verify).catch(e=>{failure=e;}).finally(()=>active.delete(work.turn.id));
        active.set(work.turn.id,{controller,task});
      }
      processLearning(db);
      await sleep(tickMs);
    }
    if (failure) throw failure;
    return true;
  } finally {
    for (const job of active.values()) job.controller.abort(new Error("Worker stopped. Check the workspace before retrying."));
    await Promise.all([...active.values()].map(job=>job.task));
    processLearning(db);
    db.prepare("DELETE FROM worker WHERE owner=?").run(owner);
    db.close();
  }
}

if (process.argv[2] === "worker" && path.basename(process.argv[1] || "") === "residents.mjs") {
  const quit = new AbortController();
  for (const name of ["SIGINT","SIGTERM"]) process.once(name,()=>quit.abort());
  const idleExit = process.argv.includes("--idle-exit");
  import("./resident-provider.mjs").then(async ({runTurn}) => {
    // A foreground service can take over once a temporary desktop worker retires.
    while (!quit.signal.aborted && !await runWorker(runTurn,{idleExit,signal:quit.signal})) {
      if (idleExit) break;
      await sleep(5000);
    }
  }).catch(error=>{console.error(error);process.exitCode=1;});
}
