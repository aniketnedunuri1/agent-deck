// Desktop only. The renderer supplies an opaque task ID, never a command,
// working directory, server address or script path.
const {execFile} = require("node:child_process");
const {promisify} = require("node:util");
const {createHash} = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const hash = value => createHash("sha256").update(value).digest("hex");
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const title = name => name.replace(/^[^\p{L}\p{N}~/]+/u,"").split(/\s+\|\s+/)[0].trim().toLowerCase();

function matches(row, tab) {
  // Only original imported chats had a native tab. Never use a partial
  // title, a renamed card, a directory alone or its position in a list.
  if (!row.general || !/^[a-f0-9]{32}$/.test(row.thread) || !row.partnerId) return false;
  const original = title(row.owner.replace(/ · \d+$/, ""));
  return original.length>3 && !["codex","claude","new session"].includes(original)
    && hash(row.provider+"\0"+tab.cwd)===row.partnerId && title(tab.name)===original;
}

async function apple(script,...args) {
  const {stdout}=await promisify(execFile)("/usr/bin/osascript",["-e",script,...args],{timeout:12000,
    // Script is constant. All dynamic values travel as arguments.
    encoding:"utf8"});
  return stdout.trim();
}

async function terminals() {
  const text=await apple(`if application id "com.mitchellh.ghostty" is not running then return ""
    tell application "Ghostty"
      set answer to ""
      repeat with t in terminals
        set answer to answer & id of t & (ASCII character 31) & (working directory of t) & (ASCII character 31) & (name of t) & linefeed
      end repeat
      return answer
    end tell`);
  return text.split("\n").map(line=>line.split("\x1f")).filter(parts=>parts.length===3)
    .map(([id,cwd,name])=>({id,cwd,name}));
}

async function focus(id) {
  await apple(`on run argv
    tell application "Ghostty"
      focus (first terminal whose id is (item 1 of argv))
      activate
    end tell
  end run`,id);
}

async function launch({executable,script,origin,taskId,home}) {
  const command=["/usr/bin/env","-u","NODE_OPTIONS","-u","NODE_PATH","ELECTRON_RUN_AS_NODE=1",
    executable,script,origin,taskId].map(quote).join(" ");
  return apple(`on run argv
    tell application "Ghostty"
      set cfg to new surface configuration
      set initial working directory of cfg to item 1 of argv
      set command of cfg to item 2 of argv
      set wait after command of cfg to false
      if (count of windows) = 0 then
        set w to new window with configuration cfg
        set target to focused terminal of selected tab of w
      else
        set previousIds to id of every terminal
        try
          set t to new tab in front window with configuration cfg
          set target to focused terminal of t
        on error number -1708
          repeat 20 times
            set createdIds to {}
            repeat with candidate in (id of every terminal)
              if (contents of candidate) is not in previousIds then set end of createdIds to contents of candidate
            end repeat
            if (count of createdIds) = 1 then exit repeat
            delay 0.05
          end repeat
          if (count of createdIds) is not 1 then error "Could not identify new tab."
          set target to first terminal whose id is (item 1 of createdIds)
        end try
      end if
      focus target
      activate
      return id of target
    end tell
  end run`,home,command);
}

function bridge(config,io={terminals,focus,launch}) {
  const file=path.join(config.store,"shared-ghostty.json");
  let queue=Promise.resolve();
  async function open(taskId,choice) {
    if (!/^[a-f0-9-]{32,36}$/.test(taskId)) throw Error("Invalid task");
    const rows=await config.roster();
    const row=rows.find(r=>r.taskId===taskId && !r.archived);
    if (!row) return {error:"Reopen this task in Agent Deck."};
    if (row.execution==="local") choice="shared";
    const tabs=await io.terminals();
    const key=hash(config.origin+"\0"+taskId);
    const links=JSON.parse(await fs.readFile(file,"utf8").catch(error=>{
      if(error.code!=="ENOENT") throw error;
      return "{}";
    }));
    const live=Object.fromEntries(Object.entries(links).filter(([,v])=>tabs.some(t=>t.id===v.id)));
    const sharedKey=key+"-shared";
    const known=choice==="shared" ? live[sharedKey] : live[key];
    const native=tabs.filter(t=>matches(row,t) && !Object.entries(live).some(([k,v])=>k!==key && v.id===t.id));
    let id=known?.id, local=known?.local;
    if (!id && choice!=="shared") {
      const ambiguous=native.length>1 || native.some(t=>rows.filter(r=>matches(r,t)).length!==1);
      const candidates=native.length || !row.general || !/^[a-f0-9]{32}$/.test(row.thread) ? native :
        tabs.filter(t=>hash(row.provider+"\0"+t.cwd)===row.partnerId &&
          !Object.values(live).some(v=>v.id===t.id) && !rows.some(r=>matches(r,t)));
      if (choice) {
        id=candidates.find(t=>t.id===choice)?.id;
        if(!id) return {error:"That tab is no longer available."};
      } else if (ambiguous || (!native.length && candidates.length && !live[sharedKey])) {
        return {choices:candidates.map(t=>({id:t.id,name:t.name}))};
      } else id=native[0]?.id;
      local=!!id;
      if(!id) id=live[sharedKey]?.id;
    }
    if (id) await io.focus(id);
    else {
      id=await io.launch({...config,taskId});
      local=false;
    }
    if(!id) throw Error("Missing terminal ID");
    live[local ? key : sharedKey]={id,local};
    await fs.writeFile(file+".tmp",JSON.stringify(live),{mode:0o600});
    await fs.rename(file+".tmp",file);
    return {local};
  }
  return (id,choice) => {
    const result=queue.then(()=>open(id,choice));
    queue=result.catch(()=>{});
    return result;
  };
}

module.exports={bridge,terminals,focus,launch};
