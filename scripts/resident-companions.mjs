// The existing Mac ledger and the shared queue count different sources.
// Imported exchanges already contributed to the Mac ledger.
import { createHash } from "node:crypto";

const hash=value=>createHash("sha256").update(value).digest("hex");
const pair=(folder,agent)=>hash(JSON.stringify([folder,agent]));
const types=["test","commit","fix","merge","deploy"];
const hex=/^[a-f0-9]{64}$/;

export function installCompanions(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS companion_origins(
    pair TEXT PRIMARY KEY,id TEXT UNIQUE NOT NULL,turns INTEGER,fast INTEGER,night INTEGER,zone TEXT);
    CREATE TABLE IF NOT EXISTS companion_rewards(
    pair TEXT,kind TEXT,ref TEXT,PRIMARY KEY(pair,kind,ref))`);
}

// Offline import. Only opaque IDs, counts, timezone and hashed rewards cross devices.
export function seedCompanions(db,projects,seeds) {
  const allowed=new Set(projects.flatMap(p=>["codex","claude"].map(agent=>pair(p.folder,agent))));
  const add=db.prepare("INSERT OR IGNORE INTO companion_origins VALUES(?,?,?,?,?,?)");
  const reward=db.prepare("INSERT OR IGNORE INTO companion_rewards VALUES(?,?,?)");
  for(const seed of seeds) {
    const {key,id,turns,fast,night,zone,bonuses}=seed;
    if(!allowed.has(key)||!hex.test(id)||![turns,fast,night].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=turns))
      throw Error("Invalid companion.");
    new Intl.DateTimeFormat("en",{timeZone:zone});
    add.run(key,id,turns,fast,night,zone);
    if(db.prepare("SELECT id FROM companion_origins WHERE pair=?").get(key)?.id!==id)
      throw Error("Project already has a different companion.");
    for(const [kind,ref] of bonuses) {
      if(!types.includes(kind)||!hex.test(ref)) throw Error("Invalid milestone.");
      reward.run(key,kind,ref);
    }
  }
}

export function companions(db,projects,rows) {
  const origins=new Map(db.prepare("SELECT * FROM companion_origins").all().map(o=>[o.pair,o]));
  const result=new Map();
  const clocks=new Map();
  const defaultZone=origins.values().next().value?.zone ?? "UTC";
  function profile(folder,agent) {
    const key=pair(folder,agent);
    const origin=origins.get(key);
    if(!result.has(key)) result.set(key,{
      id:origin?.id ?? key,project:projects.find(p=>p.folder===folder)?.name ?? folder.split("/").pop(),
      agent,turns:origin?.turns ?? 0,fast:origin?.fast ?? 0,night:origin?.night ?? 0,bonuses:{},
    });
    return result.get(key);
  }
  for(const {folder} of projects) for(const agent of ["codex","claude"])
    if(origins.has(pair(folder,agent))) profile(folder,agent);
  for(const row of rows) row.partnerId=profile(row.project,row.provider).id;
  for(const {project,provider,createdAt,durationMs,imported} of db.prepare(`
    SELECT k.project,t.provider,t.createdAt,t.durationMs,t.request LIKE 'import:%' AS imported
    FROM turns t JOIN tasks k ON t.taskId=k.id JOIN agents a ON a.id=k.thread
    WHERE json_extract(a.profile,'$.chat')=1 AND t.local=0 AND t.status='completed'
      AND t.provider IN ('codex','claude')`).all()) {
    const origin=origins.get(pair(project,provider));
    if(origin && imported) continue;
    const p=profile(project,provider);
    p.turns++;
    if(provider==="codex" && durationMs>0 && durationMs<=60000) p.fast++;
    const zone=origin?.zone ?? defaultZone;
    if(!clocks.has(zone)) clocks.set(zone,new Intl.DateTimeFormat("en-US",{timeZone:zone,hour:"numeric",hourCycle:"h23"}));
    const hour=Number(clocks.get(zone).format(createdAt+(durationMs||0)));
    if(hour>=22 || hour<5) p.night++;
  }
  for(const r of db.prepare("SELECT pair,kind,count(*) AS n FROM companion_rewards GROUP BY pair,kind").all()) {
    const p=result.get(r.pair);
    if(p) p.bonuses[r.kind]=r.n;
  }
  return [...result.values()];
}

export function award(db,partners,{id,kind,ref}) {
  if(!types.includes(kind)||!hex.test(id)||typeof ref!=="string"||!ref.trim()||ref.length>200||
    !partners.some(p=>p.id===id)) throw Error("Choose a companion and enter a milestone reference.");
  const key=db.prepare("SELECT pair FROM companion_origins WHERE id=?").get(id)?.pair ?? id;
  if(!db.prepare("INSERT OR IGNORE INTO companion_rewards VALUES(?,?,?)").run(key,kind,hash(ref.trim().toLowerCase())).changes)
    throw Error("Already awarded for this reference.");
}
