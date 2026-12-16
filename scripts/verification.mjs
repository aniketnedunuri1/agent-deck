import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import net from "node:net";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { previewUrl } from "./qa-plan.mjs";

const filePattern = /(?:\.(?:spec|test)\.[cm]?[jt]sx?$|(?:^|\/)(?:test[-_].+|.+_test)\.(?:py|[cm]?[jt]sx?|go)$|(?:^|\/)(?:tests?|__tests__)\/.+\.(?:py|[cm]?[jt]sx?)$)/i;
export async function testSnapshot(cwd) {
  const files = new Map();
  let count = 0;
  async function walk(dir, depth) {
    for (const entry of await fs.readdir(path.join(cwd,dir), {withFileTypes:true}).catch(()=>[])) {
      if (++count > 30000) return;
      if (entry.name.startsWith(".") || ["node_modules","dist","build","coverage","vendor","target","__pycache__"].includes(entry.name)) continue;
      const name = path.join(dir,entry.name);
      if (entry.isDirectory() && depth < 10) await walk(name,depth+1);
      if (entry.isFile() && filePattern.test(name)) {
        const content = await fs.readFile(path.join(cwd,name)).catch(()=>null);
        if (content) files.set(name,createHash("sha256").update(content).digest("hex"));
      }
    }
  }
  await walk("",0);
  return files;
}

export function instructions(mode,{browser=true}={}) {
  const lines = [];
  if (["testing","full"].includes(mode)) lines.push(
    "Write or update focused automated regression tests for this task using the existing test framework. Do not weaken tests. Name the test files in your report. If there is no appropriate test, explain why.");
  if (browser && ["browser","full"].includes(mode)) lines.push(
    'End your report with one fenced block tagged deck-browser containing JSON like {"path":"/","steps":[{"click":"button.open"},{"expect":"[role=dialog]"}]}.',
    "Supply a real task-specific smoke test with up to 8 safe, non-mutating steps using CSS selectors. Use click for navigation or toggles and finish with expect for a visible result. No submissions, purchases, writes, destructive actions, credentials or external navigation. Use an empty steps array if a safe check is impossible.");
  return lines.join("\n");
}

function browserPlan(text) {
  const block = text.match(/```deck-browser\s*([\s\S]*?)```/i);
  if (!block) return;
  try {
    const {path:route="/",steps} = JSON.parse(block[1]);
    if (typeof route !== "string" || !/^\/(?!\/)/.test(route) || !Array.isArray(steps) || steps.length > 8) return;
    if (!steps.every(step=>step && Object.keys(step).length===1 && typeof (step.click ?? step.expect)==="string" &&
        (step.click ?? step.expect).length<=300)) return;
    if (steps.length && !steps.at(-1).expect) return;
    return {route,steps};
  } catch { return; }
}

const clean = s => s.replace(/\u001b\[[0-9;]*m/g,"").replace(/((?:token|api[_-]?key|password|authorization)\s*[:=]\s*)[^\n]+/gi,"$1[redacted]").slice(-3000);
const skipped = (name,detail) => ({name,status:"skipped",detail});

// Run only known project entry points. No command strings from agent output.
function launch(cwd, command) {
  const [bin,...args] = command;
  // Standalone Next injects its absolute project root and production mode into the host process.
  const env={...process.env,CI:"true",NO_COLOR:"1",PWD:cwd};
  for(const key of Object.keys(env)) {
    if (/^_*NEXT_PRIVATE_|^__NEXT_|^(NODE_ENV|PORT|HOSTNAME|ELECTRON_RUN_AS_NODE)$/.test(key)) delete env[key];
  }
  const child = spawn(bin,args,{cwd,env,detached:true,stdio:["ignore","pipe","pipe"]});
  let text = "", exit;
  for (const pipe of [child.stdout,child.stderr]) pipe.on("data",b=>{text=(text+b.toString()).slice(-12000);});
  const done = new Promise(resolve=>{
    child.once("error",err=>{text=err.message;exit=-1;resolve();});
    child.once("close",code=>{exit=code ?? -1;resolve();});
  });
  return {
    done, get code(){return exit;}, get output(){return clean(text);},
    async stop() {
      if (!child.pid || exit !== undefined) return;
      const kill = signal => {try {process.kill(-child.pid,signal);} catch (e) {if(e.code!=="ESRCH") throw e;}};
      kill("SIGTERM");
      await Promise.race([done, wait(1500,undefined,{ref:false})]);
      if (exit===undefined) kill("SIGKILL");
    },
  };
}

export async function checkCommand(cwd,name,cmd,stopped) {
  const processRun = launch(cwd,cmd);
  const started=Date.now();
  let reason;
  while (processRun.code === undefined) {
    if (stopped() || Date.now()-started>300000) {
      reason=stopped()?"Cancelled":"Timed out after five minutes";
      await processRun.stop();
      break;
    }
    await Promise.race([processRun.done,wait(200)]);
  }
  const empty = name==="Tests" && /no tests? (?:found|ran|collected)|\b0 tests? (?:passed|collected)|^# tests 0$/im.test(processRun.output);
  return {name,command:cmd.join(" "),exitCode:processRun.code,ms:Date.now()-started,
    status:reason || processRun.code!==0 ? "failed" : empty ? "skipped" : "passed",
    detail:[reason,processRun.output].filter(Boolean).join("\n")};
}

async function freePort() {
  const server=net.createServer();
  return new Promise((resolve,reject)=>{
    server.once("error",reject);
    server.listen(0,"127.0.0.1",()=>{
      const {port}=server.address();
      server.close(()=>resolve(port));
    });
  });
}

async function browserChecks({task,dir,stopped,add},pkg,manager) {
  const plan=browserPlan(task.build);
  let server, browser, timer, nextPreview=false;
  try {
    let url=previewUrl(task.preview);
    if (!url) {
      const dev=pkg.scripts?.dev || "";
      const next=/^next dev(?: |$)/.test(dev);
      nextPreview=next;
      if (!next && !/^vite(?: |$)/.test(dev))
        return add(skipped("Browser","Provide a running localhost URL. Automatic startup supports Next.js and Vite dev scripts."));
      const port=await freePort();
      url="http://127.0.0.1:"+port;
      server=launch(task.cwd,[manager,"run","dev",...(manager==="npm"?["--"]:[]),next?"--hostname":"--host","127.0.0.1","--port",String(port)]);
      const start=Date.now();
      let ready=false;
      while (!stopped() && server.code===undefined && Date.now()-start<45000) {
        try {await fetch(url,{signal:AbortSignal.timeout(3000),redirect:"manual"});ready=true;break;} catch {await wait(300);}
      }
      if (server.code!==undefined) throw new Error("Preview server exited. "+server.output);
      if (!ready && !stopped()) throw new Error("Preview server timed out. "+server.output);
    }
    if (stopped()) return;
    const origin=new URL(url).origin;
    const target=task.preview && new URL(url).href!==origin+"/" ? new URL(url) : new URL(plan?.route ?? "/",url);
    if (target.origin!==origin) throw new Error("Preview route must stay on the local app.");
    const {chromium}=await import("playwright-core");
    browser=await chromium.launch({channel:"chrome",headless:true,timeout:15000,chromiumSandbox:true});
    timer=setInterval(()=>{if(stopped()) void browser.close().catch(()=>{});},400);
    for (const [name,width,height] of [["Desktop",1366,850],["Mobile",390,844]]) {
      if (stopped()) break;
      const context=await browser.newContext({viewport:{width,height},serviceWorkers:"block",acceptDownloads:false});
      const page=await context.newPage();
      const errors=[];
      const notes=[];
      const shot=name.toLowerCase()+".png";
      let captured;
      try {
        await context.route("**/*",route=>{
          const req=route.request();
          const local=new URL(req.url()).origin===origin;
          return local && ["GET","HEAD"].includes(req.method()) ? route.continue() : route.abort();
        });
        await context.routeWebSocket("**/*",ws=>{
          const socket=new URL(ws.url());
          if(nextPreview && socket.origin===origin.replace(/^http/,"ws") &&
             ["/_next/hmr","/_next/webpack-hmr"].includes(socket.pathname)) {
            ws.connectToServer();
          } else void ws.close();
        });
        page.on("pageerror",e=>errors.push(e.message));
        page.setDefaultTimeout(5000);
        const response=await page.goto(target.href,{waitUntil:"domcontentloaded",timeout:30000});
        if (!response?.ok()) throw new Error("Page returned HTTP "+response?.status());
        notes.push(target.pathname+" · "+width+" × "+height);
        await page.locator("body").waitFor({state:"visible"});
        await page.waitForLoadState("load",{timeout:10000});
        await page.waitForTimeout(nextPreview?1200:500);
        for (const step of plan?.steps ?? []) {
          if (stopped()) break;
          if (step.click) await page.locator(step.click).click();
          else await page.locator(step.expect).waitFor({state:"visible"});
          notes.push((step.click?"Clicked ":"Visible ")+(step.click ?? step.expect));
        }
        if (await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth+1)) errors.push("Horizontal overflow");
      } catch (e) {errors.push(e.message);}
      try {
        await page.screenshot({path:path.join(dir,shot),animations:"disabled",timeout:5000});
        captured=shot;
      } catch {errors.push("Screenshot unavailable");}
      await context.close().catch(()=>{});
      if (stopped()) break;
      add({name,status:errors.length?"failed":"passed",screenshot:captured,detail:clean([...notes,...errors].join("\n"))});
    }
    if (!plan?.steps.length) add(skipped("Interaction","No valid flow was supplied. Only page loading and layout were checked."));
  } catch (e) {
    add({name:"Browser",status:"failed",detail:clean(e.message)});
  } finally {
    clearInterval(timer);
    await browser?.close().catch(()=>{});
    await server?.stop();
  }
}

export async function verify(options) {
  const {task,stopped,add,before} = options;
  const mode=task.resolvedMode;
  const cwd=task.cwd;
  if (mode==="code") return;
  const exists=async file=>(await fs.stat(path.join(cwd,file)).catch(()=>null))?.isFile();
  const pkg=await fs.readFile(path.join(cwd,"package.json"),"utf8").then(JSON.parse).catch(()=>({}));
  const manager=await exists("pnpm-lock.yaml")?"pnpm":await exists("yarn.lock")?"yarn":await exists("bun.lock") || await exists("bun.lockb")?"bun":"npm";
  const script=(...keys)=>{
    const key=keys.find(k=>typeof pkg.scripts?.[k]==="string" && !pkg.scripts[k].includes("no test specified"));
    return key && [manager,"run",key];
  };
  const run=async(name,cmd)=>{
    if (stopped()) return;
    add(cmd ? await checkCommand(cwd,name,cmd,stopped) : skipped(name,"No supported project command found."));
  };
  if (["testing","full"].includes(mode)) {
    const after=await testSnapshot(cwd);
    const changed=before ? [...after.keys()].filter(file=>before.get(file)!==after.get(file)) : task.testFiles ?? [];
    task.testFiles=changed;
    add(changed.length ? {name:"Test files changed",status:"passed",detail:changed.slice(0,30).join("\n")} :
      skipped("Test files changed","No new or modified test files detected."));
    let tests=script("test:ci","test");
    if (!tests && [...after.keys()].some(f=>f.endsWith(".py"))) tests=["python3","-m","pytest","-q"];
    if (!tests && [...after.keys()].some(f=>/\.test\.[cm]?js$/.test(f))) tests=["node","--test"];
    await run("Tests",tests);
  }
  if (mode==="full") {
    await run("Build",script("build"));
    await run("Lint",script("lint"));
    await run("Type check",script("typecheck","type-check","check:types") ||
      (await exists("tsconfig.json") && await exists("node_modules/.bin/tsc") ? ["./node_modules/.bin/tsc","--noEmit"] : null));
  }
  if (options.browser!==false && !stopped() && ["browser","full"].includes(mode)) await browserChecks(options,pkg,manager);
}

export async function dependencies(cwd) {
  const exists=name=>fs.stat(path.join(cwd,name)).then(()=>true,()=>false);
  const pkg=await fs.readFile(path.join(cwd,"package.json"),"utf8").then(JSON.parse).catch(()=>null);
  const npmLock=!!pkg&&await exists("package-lock.json");
  const deps={...pkg?.dependencies,...pkg?.devDependencies};
  const missing=deps.typescript&&!await exists("node_modules/.bin/tsc")?"TypeScript":
    Object.keys(deps).length&&!await exists("node_modules")?"node_modules":"";
  return {npmLock,missing:missing?"Missing "+missing+" in this isolated worktree. Git omits ignored dependencies.":""};
}

export const installDependencies=(cwd,stopped)=>checkCommand(cwd,"Install dependencies",
  ["npm","ci","--include=dev","--ignore-scripts","--no-audit","--no-fund"],stopped);

export async function projectChecks(mission,install,stopped,add) {
  const cwd=mission.workspace;
  if(install) {
    const result=await installDependencies(cwd,stopped);
    add(result);
    if(result.status!=="passed"||stopped())return;
  }
  const {missing}=await dependencies(cwd);
  if(missing)return add({name:"Dependencies",status:"failed",detail:missing+
    (install?" Check required tools and lifecycle scripts. npm ci ran with scripts disabled.":"")});
  await verify({task:{cwd,resolvedMode:mission.resolvedMode},browser:false,stopped,before:new Map(mission.baseline),add});
}

// Run the selected checks once at the original SHA. Builds and tests can write
// files, so never run the baseline in a builder or the integration checkout.
export async function missionPreflight(m,git,stopped,log) {
  if(!m.preflight || m.preflightResult || m.resolvedMode==="code")return;
  const cwd=path.join(path.dirname(m.workspace),"baseline-"+Date.now());
  const results=[];
  const record=check=>{
    if(check.name==="Test files changed")return;
    results.push(check.name+" "+check.status);
    log([check.name,check.status,check.command,check.detail].filter(Boolean).join("\n"));
  };
  log("Checking mission base "+m.base.slice(0,10));
  git(m.cwd,"worktree","add","--detach",cwd,m.base);
  try {
    const {npmLock}=await dependencies(cwd);
    if(m.installBuilders && npmLock) {
      const install=await installDependencies(cwd,stopped);
      record(install);
      if(install.status!=="passed")throw Error("Baseline npm ci failed. See Preflight in the activity log before retrying.");
    }
    if(stopped())throw Error("Stopped");
    const {missing}=await dependencies(cwd);
    if(missing) {
      if(m.installBuilders && npmLock)throw Error(missing+" Check the lockfile and required tools.");
      record(skipped("Baseline checks",missing));
    } else {
      await verify({task:{cwd,resolvedMode:m.resolvedMode},browser:false,stopped,add:record});
    }
    if(stopped())throw Error("Stopped");
    m.preflightResult="Base "+m.base.slice(0,10)+" · "+results.join(" · ");
    log(m.preflightResult);
  } finally {
    try {git(m.cwd,"worktree","remove",cwd);}
    catch {log("Retained baseline checkout with generated changes at "+cwd);}
  }
}

export async function environmentNotice(cwd) {
  const sample=await fs.readFile(path.join(cwd,".env.example"),"utf8").catch(()=>"");
  const names=new Set([...sample.matchAll(/^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=/gm)].map(match=>match[1]));
  const absent=[...names].filter(name=>!process.env[name]).length;
  return absent ? absent+" example environment variable(s) absent from the worker process. Check project requirements. Never copy secrets." : "";
}
