// Personal skill discovery never invokes the CLI, starts plugins, runs scripts
// or imports the user's config into a native session.
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync,
  realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { parse } from "smol-toml";

const slug=/^[a-z0-9][a-z0-9_-]{0,95}$/i;
const nameField=/^name:[ \t]*["']?([a-z0-9][a-z0-9_-]{0,95})["']?[ \t]*\r?$/im;
const maxFile=256*1024;
const privateData=/-----BEGIN [^\n]*PRIVATE KEY-----|\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[a-z0-9_-]{16,}|\bBearer\s+[a-z0-9_./+-]{16,}|\b(?:password|passwd|token|secret|api[_-]?key|access[_-]?token)["']?\s*[:=]\s*["']?(?!YOUR_|process\.env\.|os\.environ)[a-z0-9_./+-]{12,}/i;

// Reject linked files, special files and links in any component of a source path.
// A missing or malformed bundle does not disable unrelated skills.
function entries(dir) {
  try {
    if (realpathSync(/* turbopackIgnore: true */ dir)===dir) {
      return readdirSync(/* turbopackIgnore: true */ dir,{withFileTypes:true}).slice(0,512);
    }
  } catch { /* Optional source */ }
  return [];
}

function read(file) {
  let fd;
  try {
    if (realpathSync(/* turbopackIgnore: true */ file)!==file) return;
    fd=openSync(/* turbopackIgnore: true */ file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const stat=fstatSync(fd);
    if (!stat.isFile() || stat.nlink!==1 || stat.size>maxFile) return;
    const text=readFileSync(fd,"utf8");
    if (!/[\0\ufffd]/.test(text) && Buffer.byteLength(text)<=maxFile) return text;
  } catch { /* Skip unavailable entries */ }
  finally { if (fd!==undefined) closeSync(fd); }
}

function discover() {
  const home=process.env.HOME || homedir();
  const codex=process.env.CODEX_HOME || path.join(home,".codex");
  const configPath=path.join(codex,"config.toml");
  let config;
  try {
    config=lstatSync(/* turbopackIgnore: true */ configPath,{throwIfNoEntry:false}) ? parse(read(configPath)) : {};
  } catch { return []; }
  const settings=config.skills?.config;
  const disabled=new Set((Array.isArray(settings)?settings:[]).filter(s=>s?.enabled===false).map(s=>s.path));
  const catalog=new Map();
  let remaining=16*1024*1024, visits=2048;
  function visit(dir,depth,prefix="") {
    if (depth>5 || --visits<0 || catalog.size>=384 || disabled.has(dir)) return;
    const files=entries(dir);
    const file=path.join(dir,"SKILL.md");
    if (files.some(f=>f.name==="SKILL.md" && f.isFile())) {
      if (disabled.has(file)) return;
      const text=read(file);
      if (!text || privateData.test(text)) return;
      const header=/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1];
      const declared=header?.match(nameField)?.[1];
      if (!declared || !/^description:/m.test(header)) return;
      const name=prefix+declared.toLowerCase();
      if (catalog.has(name) || remaining<Buffer.byteLength(text)) return;
      remaining-=Buffer.byteLength(text);
      catalog.set(name,{dir,name,manifest:text.replace(nameField,"name: "+name),plugin:!!prefix});
      return;
    }
    for (const f of files) {
      if (f.isDirectory() && (slug.test(f.name) || f.name===".system") && f.name!=="node_modules") {
        visit(path.join(dir,f.name),depth+1,prefix);
      }
    }
  }
  visit(path.join(home,".agents","skills"),0);
  visit(path.join(codex,"skills"),0);
  visit(path.join(home,".claude","skills"),0);
  // Do not guess a plugin version or import plugin code, hooks, MCP settings,
  // agent metadata or install artifacts. Only enabled skill documents qualify.
  for (const [key,value] of Object.entries(config.plugins ?? {})) {
    const [plugin,market,...extra]=key.split("@");
    if (value?.enabled!==true || !market || extra.length || !slug.test(plugin) || !slug.test(market)) continue;
    const dir=path.join(codex,"plugins","cache",market,plugin);
    const versions=entries(dir).filter(f=>f.isDirectory() && /^\d+(?:\.\d+)+(?:-[\w.-]+)?$/.test(f.name));
    if (versions.length===1) visit(path.join(dir,versions[0].name,"skills"),0,plugin+"--");
  }
  return [...catalog.values()];
}

export function personalSkillNames() {
  return discover().map(s=>s.plugin ? s.name.replace("--",":") : s.name).sort();
}

function copyHelpers(source,dest,budget,depth=0) {
  if (depth>4 || --budget.dirs<0) return;
  for (const f of entries(source)) {
    if (budget.bytes<=0 || budget.files<=0) break;
    if (!/^[a-z0-9_][\w.-]{0,110}$/i.test(f.name) || /secret|credential|password|private|token|auth|node_modules|__pycache__/i.test(f.name)) continue;
    const file=path.join(source,f.name),target=path.join(dest,f.name);
    if (f.isDirectory()) copyHelpers(file,target,budget,depth+1);
    if (!f.isFile() || !/\.(?:md|txt|py|js|cjs|mjs|ts|sh|bash|zsh|rb|sql)$/i.test(f.name)) continue;
    const text=read(file);
    if (!text || privateData.test(text) || Buffer.byteLength(text)>budget.bytes) continue;
    mkdirSync(/* turbopackIgnore: true */ dest,{recursive:true,mode:0o700});
    writeFileSync(/* turbopackIgnore: true */ target,text,{mode:0o400,flag:"wx"});
    budget.bytes-=Buffer.byteLength(text);
    budget.files--;
  }
}

// The worker exclusively owns this private per-task home. A crash can leave
// the mirror behind. Clear it before any run, including a switch to Isolated.
export function prepareSkills(home,enabled,prompt) {
  if (!home || home===homedir() || home===process.env.HOME) throw Error("Expected a private native skill home.");
  const parent=path.join(home,".agents"),root=path.join(parent,"skills"),marker=path.join(root,".deck-skills");
  if (realpathSync(/* turbopackIgnore: true */ home)!==home) throw Error("Invalid native skill home.");
  if (lstatSync(/* turbopackIgnore: true */ parent,{throwIfNoEntry:false}) &&
      realpathSync(/* turbopackIgnore: true */ parent)!==parent) throw Error("Unexpected linked native skills directory.");
  const clear=()=>{
    if (lstatSync(/* turbopackIgnore: true */ parent,{throwIfNoEntry:false}) &&
        realpathSync(/* turbopackIgnore: true */ parent)===parent) {
      if (!lstatSync(/* turbopackIgnore: true */ root,{throwIfNoEntry:false})) return;
      if (read(marker)!=="Agent Deck") throw Error("Unexpected files in the private native skills directory.");
      rmSync(/* turbopackIgnore: true */ root,{force:true,recursive:true});
    }
  };
  clear();
  const skills=enabled ? discover() : [];
  const inputs=[];
  const budget={bytes:8*1024*1024,files:1024,dirs:1024};
  const mentions=prompt.matchAll(/(?:^|\s)[$/]([\w-]+(?::[\w-]+)?)(?=[\s.,!?)]|$)/g);
  const selected=new Set(Array.from(mentions,m=>m[1].toLowerCase().replace(":","--")));
  if (skills.length) {
    mkdirSync(/* turbopackIgnore: true */ root,{recursive:true,mode:0o700});
    writeFileSync(/* turbopackIgnore: true */ marker,"Agent Deck",{mode:0o400,flag:"wx"});
  }
  try {
    for (const skill of skills) {
      const dir=path.join(root,skill.name),file=path.join(dir,"SKILL.md");
      mkdirSync(/* turbopackIgnore: true */ dir,{recursive:true,mode:0o700});
      writeFileSync(/* turbopackIgnore: true */ file,skill.manifest,{mode:0o400,flag:"wx"});
      if (!skill.plugin) {
        for (const part of ["scripts","references"]) copyHelpers(path.join(skill.dir,part),path.join(dir,part),budget);
      }
      if (selected.has(skill.name)) inputs.push({type:"skill",name:skill.name,path:file});
    }
  } catch {
    clear();
    throw Error("Could not prepare the private personal skills copy.");
  }
  return {inputs,root:skills.length ? root : null,count:skills.length,clear};
}
