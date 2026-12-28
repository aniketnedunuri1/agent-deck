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
