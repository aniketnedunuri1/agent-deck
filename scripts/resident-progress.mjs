// Direct Cloud sessions only. Project paths come from the worker's isolated
// Git checkout, never CLI arguments or a paired Mac. No raw terminal output.
import { taskGit } from "./resident-git.mjs";
import { redactSecrets } from "./resident-codex.mjs";

const privateText=/[\p{Cc}\p{Cf}\p{Cs}\uFFFD]|password|passwd|secret|token|private|credential|api[_-]?key|authorization|bearer|cookie|\.env\b|\.npmrc|auth\.json|[\w-]{32}|:\/\/|\/Users\/|\/home\/|\/srv\/|\/var\/|\/tmp\//iu;
function clean(value) {
  return !privateText.test(value) && redactSecrets(value)===value;
}
function visible(name) {
  return name.length<=150 && /^(?:[a-zA-Z0-9_-][\w.-]*\/)*[\w-][\w.-]*\.(?:[mc]?[jt]sx?|css|scss|html|vue|svelte|py|rs|go|java|swift|md|rb|kt|sql|txt)$/i.test(name) &&
    !/(?:^|\/)(?:node_modules|dist|build|vendor|coverage|node-compile-cache)\//.test(name) && clean(name);
}
function preview(lines) {
  if (lines.some(line=>!clean(line) || /^(?:new file mode|deleted file mode|old mode|new mode) 1[26]|^index .* 1[26]|^Binary files/.test(line))) return;
  const changes=lines.filter(line=>/^[+-]/.test(line) && !/^([+]{3}|---) /.test(line));
  return changes.slice(0,12).map(line=>line.length>150 ? line.slice(0,149)+"…" : line).join("\n").slice(0,1000);
}

export async function changes(task) {
  const signal=AbortSignal.timeout(2500);
  const git=args=>taskGit(task,["--no-optional-locks",...args],{signal});
  const flags=["diff","--no-ext-diff","--no-textconv","--no-renames","--no-color","--ignore-submodules=all"];
  const [stats,others]=await Promise.all([git([...flags,"--numstat","-z","HEAD","--"]),
    git(["ls-files","--others","--exclude-standard","-z"])]);
  const files=[];
  for (const entry of stats.split("\0")) {
    const [add,del,name,...rest]=entry.split("\t");
    if (!rest.length && name && visible(name) && /^\d+$/.test(add) && /^\d+$/.test(del))
      files.push({name,add:Number(add),del:Number(del)});
  }
  for (const name of others.split("\0")) if (name && visible(name)) files.push({name,fresh:true});
  const shown=files.slice(0,40);
  const names=shown.filter(f=>!f.fresh).map(f=>f.name);
  if (names.length) {
    try {
      const patch=await git([...flags,"--unified=0","--src-prefix=a/","--dst-prefix=b/","HEAD","--",...names]);
      let room=12000;
      for (const part of patch.split(/^diff --git /m)) {
        const [header,...lines]=part.split("\n");
        const file=shown.find(f=>header==="a/"+f.name+" b/"+f.name);
        if (!file || !room) continue;
        const text=preview(lines)?.slice(0,room);
        if (text) {file.patch=text;room-=text.length;}
      }
    } catch { /* Stats remain useful when a diff is too large. */ }
  }
  return {files:shown,total:files.length};
}

export async function observeChanges(task,report,activity) {
  if (!report) return async()=>{};
  let previous, pending;
  async function check() {
    try {
      const next=await changes(task);
      if (JSON.stringify(previous)!==JSON.stringify(next)) {
        if (previous) {
          const old=new Map(previous.files.map(f=>[f.name,JSON.stringify(f)]));
          const changed=next.files.filter(f=>old.get(f.name)!==JSON.stringify(f));
          if (changed.length) activity?.("Updated " + changed.slice(0,2).map(f=>f.name).join(", ") +
            (changed.length>2 ? " and "+(changed.length-2)+" more" : ""));
        }
        previous=next;
        report(next);
      }
    } catch { /* A transient Git error must never fail or unlock a run. */ }
  }
  await check();
  const timer=setInterval(()=>{
    if (!pending) pending=check().finally(()=>{pending=undefined;});
  },8000);
  return async()=>{clearInterval(timer);await pending;await check();};
}

export function progressTracker(send) {
  const checks=new Map();
  const progress={};
  return event=>{
    if (event.files) Object.assign(progress,event);
    if (event.label) {
      checks.delete(event.label);
      checks.set(event.label,event);
      progress.checks=[...checks.values()];
    }
    if (typeof event.note==="string") {
      const note=event.note.replace(/\s+/g," ").trim();
      if (!note || !clean(note) || /[=@`]|(?:^|\s)[~\/]|DECK_CHECKPOINT/.test(note)) return;
      progress.note=note.slice(0,360);
    }
    // Keep room for the answer and other metadata in a full worker poll.
    const snapshot={...progress};
    if (snapshot.files && Buffer.byteLength(JSON.stringify(snapshot))>20000)
      snapshot.files=snapshot.files.map(file=>{const copy={...file}; delete copy.patch; return copy;});
    send(snapshot);
  };
}

// Rebuild a bounded, typed view before storing any worker-supplied data.
export function safeProgress(value) {
  if (!value || typeof value!=="object") return;
  const result={};
  const count=n=>Number.isSafeInteger(n) && n>=0 && n<1e9;
  if (typeof value.note==="string" && value.note.length<=360 && clean(value.note) && !/[=@`]|(?:^|\s)[~\/]|DECK_CHECKPOINT/.test(value.note))
    result.note=value.note;
  if (Array.isArray(value.checks)) {
    result.checks=[];
    for (const item of value.checks.slice(-12)) {
      if (!["Build","Tests","Test suite","Browser tests","Shared browser tests","Agent tests","Project checks","TypeScript","Lint","Whitespace check"].includes(item?.label) ||
          !["running","passed","failed","ended"].includes(item.state)) continue;
      const entry={label:item.label,state:item.state};
      for (const key of ["pass","fail","skipped"]) if (count(item[key])) entry[key]=item[key];
      result.checks.push(entry);
    }
  }
  if (Array.isArray(value.files)) {
    result.files=[];
    let room=12000;
    for (const f of value.files.slice(0,40)) {
      if (typeof f?.name!=="string" || !visible(f.name)) continue;
      if (f.fresh===true) {result.files.push({name:f.name,fresh:true}); continue;}
      if (!count(f.add) || !count(f.del)) continue;
      const file={name:f.name,add:f.add,del:f.del};
      if (typeof f.patch==="string" && f.patch.length<=Math.min(room,1000) &&
          f.patch.split("\n").every(line=>/^[+-]/.test(line) && clean(line))) {
        file.patch=f.patch;
        room-=f.patch.length;
      }
      result.files.push(file);
    }
    result.total=count(value.total) ? Math.max(result.files.length,value.total) : result.files.length;
  }
  return Object.keys(result).length ? result : undefined;
}
