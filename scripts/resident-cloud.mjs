import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { restricted, verifyPermissions } from "./resident-permissions.mjs";

// Only the operator/web account owns the catalog. The runner can change files
// inside a project, never rename the top level or add another allowed root.
function directory(folder) {
  if (!path.isAbsolute(folder) || folder === path.parse(folder).root ||
      realpathSync.native(/* turbopackIgnore: true */ folder) !== folder ||
      !lstatSync(/* turbopackIgnore: true */ folder).isDirectory()) throw Error("Project directory changed.");
  return folder;
}

// The worker reconstructs the newest 30 exchanges within a 32k character
// budget. Report remaining room before history starts rolling off. Neither
// model-wide tokens nor cumulative API usage measure this window.
export const historyBudget = { turns:30, characters:32000, prompt:4000, answer:8000 };

// Only inline raster images explicitly chosen for this turn are accepted.
// User filenames, paths and URLs never become CLI arguments.
export function decodeChatImages(images) {
  const invalid=()=>{throw Error("Choose up to four PNG, JPEG, WebP or GIF images totaling 8 MB or less.");};
  if (!Array.isArray(images) || !images.length || images.length>4) invalid();
  let bytes=0;
  return images.map(image=>{
    if (typeof image!=="string" || image.length>12*1024*1024) invalid();
    const match=/^data:image\/(png|jpeg|webp|gif);base64,/.exec(image);
    if (!match) invalid();
    const data=image.slice(match[0].length);
    const buffer=Buffer.from(data,"base64");
    bytes+=buffer.length;
    const ext=match[1];
    const signatures={png:"89504e470d0a1a0a",jpeg:"ffd8ff",gif:"47494638",webp:"52494646"};
    if(bytes>8*1024*1024 || buffer.toString("base64")!==data ||
      !buffer.subarray(0,8).toString("hex").startsWith(signatures[ext]) ||
      (ext==="webp" && buffer.toString("ascii",8,12)!=="WEBP")) invalid();
    return {buffer,ext};
  });
}

export function cardActivity(db, rows) {
  const b=historyBudget;
  const sizes=db.prepare(`SELECT count(*) AS turns,coalesce(sum(size),0) AS characters
    FROM (SELECT length(substr(prompt,1,?))+length(substr(answer,1,?)) AS size
      FROM turns WHERE taskId=? AND status='completed' AND local=0
      ORDER BY coalesce(dispatchOrder,rowid) DESC LIMIT ?)`);
  const latest=db.prepare(`SELECT CASE WHEN status='completed' THEN 'assistant' ELSE 'user' END AS role,
    CASE WHEN request NOT LIKE 'import:%' THEN substr(CASE WHEN status='completed' THEN answer ELSE prompt END,1,140) END AS preview
    FROM turns WHERE taskId=? ORDER BY rowid DESC LIMIT 1`);
  for (const row of rows) {
    if (row.archived) continue;
    const {turns,characters}=sizes.get(b.prompt,b.answer,row.taskId,b.turns);
    row.context=Math.max(0,Math.round(100*(1-Math.max(turns/b.turns,characters/b.characters))));
    if (!row.partnerId || row.closed) continue;
    const last=latest.get(row.taskId);
    if (last?.preview) {
      row.lastMessage=last.preview.replace(/\s+/g," ").trim();
      row.lastRole=last.role;
    }
  }
}

export function sharedRoot(env = process.env) {
  if (!env.DECK_WORKSPACE || !env.DECK_PROJECTS_DIR || env.DECK_OUTBOUND_WORKER !== "1") return;
  const root = directory(env.DECK_PROJECTS_DIR);
  for (const other of [env.DECK_WORKSPACE, env.DECK_RESIDENTS_DIR, env.DECK_WORKER_TOKEN_FILE]) {
    if (!other) continue;
    const resolved = realpathSync(/* turbopackIgnore: true */ other);
    if (resolved === root || resolved.startsWith(root + path.sep) || root.startsWith(resolved + path.sep))
      throw Error("Keep shared projects separate from agent state and the original workspace.");
  }
  return root;
}

const valid = name => typeof name === "string" && /^[\p{L}\p{N}_][\p{L}\p{N} _.()@+-]{0,79}$/u.test(name) && name === name.trim();
export function cloudFolder(folder, primary, root) {
  if (folder === primary) return directory(primary);
  if (!root || typeof folder !== "string" || path.dirname(folder) !== root || !valid(path.basename(folder)) ||
      folder !== path.join(root,path.basename(folder))) throw Error("Choose a connected project.");
  return directory(folder);
}

export function catalog(primary, root) {
  const projects = [{folder:primary,name:process.env.DECK_PROJECT_NAME || path.basename(primary)}];
  for (const entry of readdirSync(/* turbopackIgnore: true */ root,{withFileTypes:true})) {
    if (entry.isDirectory() && valid(entry.name)) projects.push({folder:path.join(root,entry.name),name:entry.name});
  }
  return projects;
}

export function createProject(name, files) {
  const root = sharedRoot();
  if (!root || !valid(name) || !Array.isArray(files) || files.length > 10000) throw Error("Choose a project name and up to 10,000 files.");
  const folder = path.join(/* turbopackIgnore: true */ root,name);
  if (catalog(process.env.DECK_WORKSPACE,root).some(p => p.name.toLowerCase() === name.toLowerCase()))
    throw Error("That project already exists. Open it or choose another name.");
  const temp = mkdtempSync(/* turbopackIgnore: true */ path.join(root,".upload-"));
  try {
    // The parent's setgid group grants the runner access after publication.
    // Never extract an archive, follow links or overwrite a previous upload.
    let total = 0;
    for (const file of files) {
      const parts = file.path.split("/");
      if (parts.length > 40 || parts.some(p => !p || p==="." || p===".." || /[\\\p{Cc}]/u.test(p) ||
          /^(?:\.git|\.codex|\.claude|\.ssh|\.env.*|\.npmrc|\.netrc|\.aws|auth\.json|credentials.*|secrets?\..*|id_rsa.*|id_ed25519.*|.*\.(?:pem|key|p12|pfx))$/i.test(p)))
        throw Error("Remove private files and invalid paths before connecting.");
      const data = Buffer.from(file.content,"base64");
      total += data.length;
      if (total > 48*1024*1024) throw Error("Choose a project up to 48 MB.");
      const base = parts.pop();
      let dir = temp;
      for (const part of parts) {
        dir = path.join(dir,part);
        mkdirSync(/* turbopackIgnore: true */ dir,{recursive:true});
        chmodSync(/* turbopackIgnore: true */ dir,0o2770);
      }
      const dest = path.join(dir,base);
      writeFileSync(/* turbopackIgnore: true */ dest,data,{flag:"wx"});
      chmodSync(/* turbopackIgnore: true */ dest,0o660);
    }
    if (lstatSync(/* turbopackIgnore: true */ folder,{throwIfNoEntry:false})) throw Error("Project already exists.");
    chmodSync(/* turbopackIgnore: true */ temp,0o2770);
    renameSync(/* turbopackIgnore: true */ temp,folder);
    return folder;
  } catch (error) {
    rmSync(/* turbopackIgnore: true */ temp,{recursive:true,force:true});
    throw error;
  }
}

export function cloudWrite(agent,turn) {
  if (agent.provider !== "codex" || turn.provider !== "codex" || turn.source !== "user" ||
      turn.thread !== agent.id || turn.agent !== agent.id || turn.runner !== "exec" ||
      agent.runner !== "exec" || agent.accessPolicy || turn.local !== 0 || turn.status !== "running") {
    throw Error("Cloud edits require a direct Codex message.");
  }
  const scope = {...restricted,files:"write"};
  verifyPermissions(agent.permissions,scope);
  verifyPermissions(turn.permissions,scope);
}

// Presentation only. Imports and agent permissions still use the raw catalog.
export function displayProjects(projects, env=process.env) {
  const archived=new Set((env.DECK_ARCHIVED_PROJECT_IDS || "").split(",").map(id=>id.trim()).filter(Boolean));
  const labels=projects.map(({repository,name},index)=>{
    if (!index && !repository) return env.DECK_PROJECT_NAME || "General Workspace";
    if (!repository) return name;
    return repository.name.split("/")[1].replace(/[-_]+/g," ").replace(/(^| )\w/g,s=>s.toUpperCase());
  });
  const used=new Set();
  return projects.map((project,i)=>{
    const {repository,projectId}=project;
    const group=archived.has(projectId) && i ? "Archived" : repository ? "GitHub projects" : i ? "Other folders" : "Workspace";
    const label=labels[i];
    let name=label;
    if (repository && labels.some((other,j)=>j!==i && other.toLowerCase()===label.toLowerCase()))
      name+=" · "+repository.name;
    if (used.has(name.toLowerCase())) name+=" · "+project.folder;
    used.add(name.toLowerCase());
    return {...project,name,group};
  });
}
