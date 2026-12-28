import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { homedir } from "node:os";
import semver from "semver";

// Version files are data, never shell input. Only use the worker executable
// or a pre-installed Node in the worker account's own NVM directory.
function read(dir,name,limit) {
  const file = path.join(dir,name);
  const stat = lstatSync(/* turbopackIgnore: true */ file,{throwIfNoEntry:false});
  if (!stat) return;
  if (!stat.isFile() || stat.size>limit) throw Error("Check the task’s "+name+" before running Node.");
  return readFileSync(/* turbopackIgnore: true */ file,"utf8").trim();
}

export function projectNode(dir) {
  const manifest=read(dir,"package.json",2*1024*1024);
  const pin=read(dir,".nvmrc",128) ?? read(dir,".node-version",128);
  if (manifest===undefined && pin===undefined) return;
  let pkg;
  try { pkg = manifest===undefined ? {} : JSON.parse(manifest); }
  catch { throw Error("Invalid package.json in the task worktree."); }
  const version = pin ?? pkg?.volta?.node;
  const engines = pkg?.engines?.node;
  if (version!==undefined && (typeof version!=="string" || !/^v?\d+(?:\.\d+){0,2}$/.test(version))) {
    throw Error("Choose a numeric Node version in .nvmrc, .node-version or volta.node.");
  }
  if (engines!==undefined && (typeof engines!=="string" || engines.length>256 || !semver.validRange(engines))) {
    throw Error("Check engines.node in package.json.");
  }
  const accepts=v=>(!version || semver.satisfies(v,version)) && (!engines || semver.satisfies(v,engines));
  if (accepts(process.versions.node)) return {node:process.execPath,version:process.versions.node};

  const root=path.join(process.env.NVM_DIR || path.join(homedir(),".nvm"),"versions","node");
  if (path.isAbsolute(root) && lstatSync(/* turbopackIgnore: true */ root,{throwIfNoEntry:false})?.isDirectory()) {
    const base=realpathSync(/* turbopackIgnore: true */ root);
    const candidates=readdirSync(/* turbopackIgnore: true */ base)
      .filter(v=>/^v\d+\.\d+\.\d+$/.test(v) && semver.valid(v) && accepts(v)).sort(semver.rcompare);
    for (const v of candidates) {
      const node=path.join(base,v,"bin","node");
      const stat=lstatSync(/* turbopackIgnore: true */ node,{throwIfNoEntry:false});
      if (stat?.isFile() && (stat.mode & 0o111) && realpathSync(/* turbopackIgnore: true */ node)===node &&
          !node.startsWith(dir+path.sep)) return {node,version:v.slice(1)};
    }
  }
  throw Error("No matching Node installation for this task. Check the repository version and install it with nvm on the worker.");
}

// Keep the original CLI lookup and login. Select the runtime only for its
// shell tools, and prevent login-shell startup files from undoing the pin.
export function nodeShellFlags(runtime,env) {
  if (!runtime) return [];
  const bin=path.dirname(runtime.node);
  const dirs=(env.PATH || "").split(path.delimiter).filter(d=>path.isAbsolute(d) && d!==bin);
  const value=[bin,...dirs].join(path.delimiter);
  return ["-c","allow_login_shell=false","-c","shell_environment_policy.set.PATH="+JSON.stringify(value)];
}
