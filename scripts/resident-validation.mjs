// Preparation creates empty tasks. Only the operator sends prompts through
// the normal UI and worker. Reporting never opens the resident write path.
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { codexFailureCategory } from "./agent-runner.mjs";
import { restricted } from "./resident-permissions.mjs";
import { routePrompt } from "./resident-routing.mjs";

const setup = "List the pinned Node major, the npm command for resident tests and the first step of the full test suite. Cite the files and script names. Inspect files only.";
const coverage = "Review the resident task tests. What proves a checkpoint survives the history window and that interrupted work requires an explicit retry? Cite test names and assertions. Inspect files only.";
const debug = "Investigate why projectNode fails with .nvmrc set to 20, .node-version set to 24, engines.node >=24 and only Node 24 installed. Trace the checks and suggest a safe correction. Cite the source. Inspect files only.";

// Alternate which arm goes first. Titles enter model context.
const cases = [
  ["Setup A", setup, "auto"],
  ["Setup B", setup, "medium"],
  ["Coverage A", coverage, "low"],
  ["Coverage B", coverage, "auto"],
  ["Debug A", debug, "auto"],
  ["Debug B", debug, "medium"],
  ["Preferences A", setup, "default"],
  ["Preferences B", setup, "default", "personal"],
].map(([title,prompt,reasoning,config="isolated"]) => ({title,prompt,reasoning,config}));

const files = [".nvmrc","package.json","scripts/test-resident-tasks.mjs","scripts/resident-node.mjs"];
const manifest = "validation.json";

function sampleFile(root,file) {
  const source = path.join(root,file);
  if (realpathSync(source)!==source || !lstatSync(source).isFile()) throw Error("Use regular files for the validation sample.");
  return readFileSync(source);
}

const checkout = path.dirname(import.meta.dirname);

async function prepare(directory,model) {
  if (process.env.DECK_WORKSPACE || process.env.DECK_OUTBOUND_WORKER === "1") throw Error("Use a local host.");
  if (!model || !/^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,99}$/.test(model)) throw Error("Pin a Codex model ID.");
  // Never reuse an existing installation, even if its queue is idle.
  mkdirSync(directory,{mode:0o700});
  const root = realpathSync(directory);
  const folder = path.join(root,"project");
  mkdirSync(path.join(folder,"scripts"),{recursive:true});
  for (const file of files) {
    writeFileSync(path.join(folder,file),sampleFile(checkout,file));
  }
  process.env.DECK_RESIDENTS_DIR = root;
  const {mutate,dataDir} = await import("./residents.mjs");
  if (dataDir !== path.join(root,"local")) throw Error("Unexpected resident directory.");
  const tasks = {};
  for (const config of ["isolated","personal"]) {
    const thread = mutate({action:"create",profile:{
      name:config==="personal" ? "Reviewer B" : "Reviewer A",provider:"codex",model,folder,
      runner:"exec",permissions:{...restricted,config},instructions:"",memory:"",routine:"",intervalMinutes:0,
    }});
    for (const item of cases.filter(c=>c.config===config)) {
      const id = mutate({action:"newTask",thread,title:item.title});
      if (item.reasoning!=="auto") mutate({action:"reasoning",thread,id,revision:0,reasoning:item.reasoning});
      tasks[item.title] = {thread,id};
    }
  }
  writeFileSync(path.join(root,manifest),JSON.stringify({model,tasks}),{flag:"wx"});
  return {directory:root,model,cases};
}

function measure(item,turns,model) {
  const {title,prompt,reasoning,config} = item;
  const row = {title,config,reasoning};
  if (!turns.length) return {...row,status:"missing"};
  if (turns.length!==1) return {...row,status:"multiple attempts"};
  const [turn] = turns;
  const scope = JSON.parse(turn.permissions);
  const route = routePrompt({provider:"codex"},prompt,reasoning);
  const personal = config==="personal" && !route.effort && Boolean(turn.effort);
  if (!turn.sameContext || !turn.samePrompt || turn.source!=="user" || turn.provider!=="codex" ||
      turn.runner!=="exec" || turn.model!==model || (turn.resolvedModel ?? model)!==model ||
      scope?.config!==config || scope.files!=="read" || scope.mcp!=="restricted" ||
      scope.servers.length || turn.reasoning!==reasoning ||
      (!personal && turn.effort!==route.effort) ||
      turn.reason!==route.reason+(personal ? " · Personal effort" : "")) {
    return {...row,status:"mismatch"};
  }
  return {...row,status:turn.status,effort:turn.effort || "provider default",
    ...(turn.status==="failed" ? {failure:codexFailureCategory(turn.error)} : {}),
    quality:turn.rating===1 ? "helpful" : turn.rating===-1 ? "needs work" : "unrated",
    durationMs:turn.durationMs ?? "unknown",inputTokens:turn.inputTokens ?? "unknown",
    outputTokens:turn.outputTokens ?? "unknown",quotaChange:"unknown"};
}

function report(directory) {
  const {model,tasks} = JSON.parse(readFileSync(path.join(directory,manifest),"utf8"));
  const folder = path.join(realpathSync(directory),"project");
  // Extra instructions and hidden files can affect the answer too.
  const expected = new Set(["scripts",...files]);
  if (realpathSync(folder)!==folder ||
      readdirSync(folder,{recursive:true,withFileTypes:true}).some(entry=>
        entry.isSymbolicLink() || !expected.has(path.relative(folder,path.join(entry.parentPath,entry.name)))) ||
      files.some(file=>!sampleFile(folder,file).equals(sampleFile(checkout,file)))) {
    throw Error("Validation project changed. Check the project and source revision before comparing results.");
  }
  const db = new DatabaseSync(path.join(directory,"local","state.sqlite"),{readOnly:true});
  try {
    db.exec("BEGIN");
    const attempts = db.prepare(`SELECT t.prompt=? AS samePrompt,
      (k.title=? AND k.project=? AND k.checkpointEdited=0 AND t.agent=t.thread
       AND json_extract(a.profile,'$.instructions')='' AND json_extract(a.profile,'$.memory')=''
       AND NOT EXISTS (SELECT 1 FROM facts f JOIN turns s ON s.id=f.sourceTurnId WHERE s.thread=t.thread)
      ) AS sameContext,
      t.provider,t.source,t.runner,t.model,t.resolvedModel,
      t.permissions,t.effort,t.reason,t.status,t.error,t.rating,t.durationMs,t.inputTokens,t.outputTokens,k.reasoning
      FROM turns t JOIN tasks k ON t.taskId=k.id JOIN agents a ON a.id=t.agent
      WHERE t.taskId=? AND t.thread=? AND t.local=0`);
    const results = cases.map(item=>{
      const {thread,id} = tasks[item.title];
      return measure(item,attempts.all(item.prompt,item.title,folder,id,thread),model);
    });
    // Count every non-local row, even retries and accidental sends in General.
    // A queued or failed turn does not establish provider receipt.
    const {nonLocalTurns} = db.prepare("SELECT count(*) AS nonLocalTurns FROM turns WHERE local=0").get();
    const ratedPairs = [];
    for (let i=0;i<results.length;i+=2) {
      const pair = results.slice(i,i+2);
      if (pair.every(row=>row.status==="completed" && row.quality!=="unrated")) {
        ratedPairs.push(pair.map(row=>row.title));
      }
    }
    return {model,nonLocalTurns,ratedPairs,results};
  } finally {
    db.close();
  }
}

const [command,directory,model,...extra] = process.argv.slice(2);
if (!directory || extra.length || !(command==="prepare" || (command==="report" && model===undefined))) {
  throw Error("Use prepare NEW_DIRECTORY MODEL or report DIRECTORY.");
}
console.log(JSON.stringify(command==="prepare" ? await prepare(directory,model) : report(directory),null,2));
