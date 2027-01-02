// Run against the production build with synthetic UI data, never the desktop DB.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import next from "next";
import { chromium } from "playwright-core";

const folder="/fixtures/demo";
const access={folder,files:"write",internet:false,verify:true,revision:1};
const permissions={config:"personal",files:"write",mcp:"restricted",servers:[]};
const agent={id:"forge",name:"Forge",runner:"native",provider:"codex",model:"fixture",permissions,
  instructions:"",memory:"",routine:"",intervalMinutes:60,paused:false,nextRun:null,providerLimitedUntil:null,
  folder,projects:[folder],access:[access],dailyLimit:null,runsToday:1};
const task={id:"demo",thread:agent.id,title:"General",control:{state:"agent",revision:0,mine:false},
  native:null,worktree:null,revision:1,evidence:"",decisions:"",nextActions:"",
  objective:"",progress:"",reasoning:"auto",latestTurnId:"failed"};
const turn={id:"failed",taskId:task.id,thread:agent.id,agent:agent.id,permissions,runner:"native",
  provider:"codex",source:"user",prompt:"Run checks",answer:"Review findings\n\nAutomatic Docker verification is pending.\n\n"+ "Technical evidence. ".repeat(25),status:"failed",trace:"npm test",
  sequence:1,local:0,model:agent.model,effort:"medium",reason:"Review",error:"Check failed",
  durationMs:1500,inputTokens:null,outputTokens:null,rating:null,
  activity:"Checking",createdAt:Date.now(),verification:{status:"failed",summary:"Check failed",output:"fixture"}};
const data={personal:{desktop:"b".repeat(64),mac:"a".repeat(64),model:agent.model,effort:"medium",servers:[]},agents:[agent],
  settings:{provider:"codex",model:agent.model,cliOnly:true,maxConcurrent:2},
  host:{name:"Fixture",outbound:false,links:[]},project:folder,tasks:[task],rooms:[],delegations:[],turns:[turn],
  facts:[],capacity:{running:0,queued:0,memoryLimited:false},online:true,expected:false,
  approvals:[],forge:null,folderOnly:true,writeGrant:null};
// Exercise the Mac renderer without connecting to an actual shared Deck.
process.env.DECK_DESKTOP_ORIGIN="https://fixture.invalid";
const app=next({dev:false,hostname:"127.0.0.1"});
const handle=app.getRequestHandler();
const server=createServer((req,res)=>{
  const url=new URL(req.url,"http://127.0.0.1");
  if (!url.pathname.startsWith("/api/")) return handle(req,res);
  res.setHeader("Content-Type","application/json");
  if (url.pathname==="/api/sessions") return res.end(JSON.stringify({sessions:[],scannedAt:Date.now()}));
  if (url.pathname==="/api/residents" && url.searchParams.get("view")==="sessions") return res.end("[]");
  if (url.pathname==="/api/residents" && !url.searchParams.has("view")) return res.end(JSON.stringify(data));
  if (url.pathname==="/api/meta") return res.end(JSON.stringify({installed:[],recentDirs:[],home:""}));
  res.writeHead(404).end("{}");
});
// All traffic stays inside the synthetic browser fixture above.
async function checkWorkspace(page, origin, width) {
  const time = Date.now();
  const sessions = ["Design review", "Navigation fixes"].map((title, i) => ({
    title, key: "codex:workspace-" + i, agent: "codex", live: true, pid: 100 + i,
    cwd: "/fixtures/" + "project-".repeat(12), terminalId: "term-" + i,
    startedAt: time - 60000, updatedAt: time - i * 10000, hasTranscript: true,
    status: i ? "running" : "waiting", context: 72, lastMessage: "preview".repeat(80),
  }));
  const writes = [];
  await page.route("**/api/**", route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (req.method() !== "GET") {
      writes.push(url.pathname);
      return route.abort();
    }
    if (url.pathname === "/api/sessions")
      return route.fulfill({json: {sessions, scannedAt: time, ghostty: "ok"}});
    if (url.pathname === "/api/transcript")
      return route.fulfill({json: {items: [{kind: "assistant", text: "```ts\n" + "long".repeat(90) + "\n```"}]}});
    return route.fallback();
  });
  const button = name => page.getByRole("button", {name, exact: true}).first();
  const fit = async () => assert.deepEqual(await page.evaluate(() => {
    const nodes = document.querySelectorAll("body, .skyline, .party-tools, .party-card, .conversation header, .message-composer");
    return Array.from(nodes).filter(node => node.clientWidth && (node.scrollWidth > node.clientWidth + 1 ||
      node.getBoundingClientRect().right > innerWidth + 1)).map(node => node.className);
  }), [], "Workspace controls must fit at " + width);
  await page.goto(origin);
  const rows = page.locator(".party-row");
  await rows.first().waitFor();
  if (width < 768) {
    await button("Navigation").click();
    await page.locator("#workspace-navigation .commands:focus").waitFor();
    await page.keyboard.press("Escape");
    await page.locator('button[aria-label="Navigation"]:focus').waitFor();
  }
  await fit();
  assert.ok(await rows.first().locator(".condition small").isVisible(), "Grouped rows retain timestamps");
  assert.ok(await rows.first().locator("meter").isVisible(), "Context stays visible alongside timestamps");
  const search = page.getByLabel("Filter sessions");
  assert.ok((await search.boundingBox()).width >= 140);
  await button("All").click();
  await page.getByLabel("Sort sessions").selectOption("status");
  assert.equal(await rows.first().getAttribute("data-session-key"), sessions[1].key);
  await page.getByLabel("Sort sessions").selectOption("recent");
  assert.equal(await rows.first().getAttribute("data-session-key"), sessions[0].key);
  await page.getByLabel("Sort sessions").selectOption("oldest");
  assert.equal(await rows.first().getAttribute("data-session-key"), sessions[1].key);
  await button("Folders").click();
  await page.locator(".session-folder").waitFor();
  await search.fill("Design");
  assert.equal(await rows.count(), 1);
  await search.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  assert.ok(await search.evaluate(node => node === document.activeElement));
  await search.press("ArrowDown");
  assert.equal(await rows.first().evaluate(node => node === document.activeElement), true);
  await page.keyboard.press("Enter");
  const message = page.getByLabel("Message Codex", {exact: true});
  await message.waitFor();
  await page.locator(".conversation header").getByRole("heading", {name: sessions[0].title}).waitFor();
  await page.locator(".conversation header").getByText("Codex", {exact: true}).waitFor();
  await page.locator(".prose-chat pre").waitFor();
  assert.equal(await rows.first().getAttribute("aria-current"), "true");
  await message.fill("Keep this draft");
  await message.press("Shift+Enter");
  await page.keyboard.insertText("Second line");
  const draft = "Keep this draft\nSecond line";
  assert.equal(await message.inputValue(), draft);
  await page.setViewportSize({width, height: 470});
  await fit();
  for (const control of [message, button("Send")]) {
    const rect = await control.boundingBox();
    assert.ok(rect && rect.y >= 0 && rect.y + rect.height <= 471, "Composer visible with reduced height");
  }
  await button("Close").click();
  await search.waitFor();
  assert.equal(await search.inputValue(), "Design");
  await search.press("Enter");
  await message.waitFor();
  assert.equal(await message.inputValue(), draft);
  assert.deepEqual(writes, []);
  if (width === 768) {
    await page.getByRole("button", {name: /^Idle/}).click();
    await search.waitFor();
    assert.equal(await rows.count(), 1);
    await search.press("Enter");
    assert.equal(await message.inputValue(), draft);
  }
  await button("Close").click();
  await page.setViewportSize({width, height: 812});
  await search.fill("");
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog", {name: "Command Palette"}).waitFor();
  await page.locator("[data-slot=command-input]").fill("Navigation fixes");
  await page.getByRole("option", {name: /Navigation fixes/}).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({state: "detached"});
  console.log("Responsive session navigation and draft passed at", width);
}

// Next installs exception handlers. Only signal success after both checks and cleanup.
process.exitCode=1;
let browser;
try {
  await app.prepare();
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const origin="http://127.0.0.1:"+server.address().port;
  browser=await chromium.launch({headless:true,chromiumSandbox:true,
    ...(process.env.CHROME_BIN ? {executablePath:process.env.CHROME_BIN} : {channel:"chrome"})});
  {
    const page=await browser.newPage({viewport:{width:1280,height:812},serviceWorkers:"block"});
    page.setDefaultTimeout(10000);
    const writes=[];
    const local=[];
    const partner={id:"a".repeat(64),agent:"codex",project:"/Users/test/Recent Project",turns:1,fast:0,night:0,bonuses:{}};
    const sharedCard={taskId:"shared",partnerId:partner.id,provider:"codex",project:"/srv/Paired",
      title:"Shared task",owner:"Forge",control:"agent",status:"idle",updatedAt:Date.now()};
    let recentRequests=0;
    let releaseHistory;
    const delayedHistory=new Promise(resolve=>{releaseHistory=resolve;});
    const projects=["Unpaired","Paired"].map(name=>({name,folder:"/srv/"+name,projectId:name}));
    await page.route("**/*",async route=>{
      const req=route.request();
      const url=new URL(req.url());
      if (url.origin!==origin) return route.abort();
      if (req.method()==="POST") {
        writes.push([url.pathname,req.postDataJSON()]);
        if (req.postDataJSON().action==="launch") {
          const pid=4242+local.length;
          const launchId="fixture-"+pid;
          local.push({key:"codex:pid-"+pid,agent:"codex",title:"Local test "+pid,cwd:partner.project,
            live:true,tty:"ttys"+pid,terminalId:"term-"+pid,pid,launchId,status:"waiting",startedAt:Date.now(),
            updatedAt:Date.now(),hasTranscript:false,partnerId:partner.id});
          return route.fulfill({json:{ok:true,launchId}});
        }
        return route.fulfill({json:{ok:true}});
      }
      if (url.pathname==="/api/sessions") return route.fulfill({json:{
        scannedAt:Date.now(),sessions:local,ghostty:"ok",dex:[partner],
      }});
      if (url.pathname==="/api/transcript") return route.fulfill({json:{
        items:[{kind:"assistant",text:"Local transcript loaded",ts:Date.now()}],
      }});
      if (url.pathname==="/api/shared") return route.fulfill({json:{
        projects,rows:[sharedCard],partners:[],online:true,routing:true,mac:{grants:["Paired"],capabilities:[]},
      }});
      if (url.pathname==="/api/meta") {
        const recentDirs=url.search ? [] : ["/Users/test/Recent Project"];
        if (!url.search) recentRequests++;
        if (!url.search && recentRequests===3) await delayedHistory;
        const lastDir=!url.search && recentRequests!==4 ? "/Users/test/Last Project" : undefined;
        return route.fulfill({json:{home:"/Users/test",recentDirs,lastDir,installed:["codex"],ghostty:"ok"}});
      }
      return route.continue();
    });
    await page.addInitScript(()=>{
      window.picks=[];
      window.agentDeck={focusApp:async()=>{},pickFolder:async start=>{
        window.picks.push(start);
        return window.picks.length===1 ? null : "/Users/test/My Project";
      }};
    });
    await page.goto(origin+"/shared");
    await page.getByText("Cloud online").waitFor({state:"attached"});
    const button=name=>page.getByRole("button",{name,exact:true}).first();
    await button("New task").click();
    const cwd=page.locator("#cwd");
    const prompt=page.getByLabel("First message (optional)");
    await cwd.fill("Paired");
    await button("Local").click();
    assert.equal(await page.getByLabel("Launch destination").innerText(),"Shared chat");
    assert.deepEqual(await page.evaluate(()=>window.picks),[]);
    await button("Cloud").click();
    await cwd.fill("Unpaired");
    await prompt.fill("Local draft");
    assert.equal(recentRequests,0);
    await button("Local").click();
    await page.getByText(/This session stays on your Mac/).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.picks),[]);
    await page.waitForFunction(()=>document.querySelector("#cwd")?.value==="~/Last Project");
    const run=page.getByRole("button",{name:/Run task/});
    assert.ok(await run.isEnabled());
    await cwd.fill("");
    assert.ok(await run.isDisabled());
    await button("Browse").click();
    assert.ok(await run.isDisabled());
    await button("Browse").click();
    assert.equal(await cwd.inputValue(),"~/My Project");
    const recent=page.getByLabel("Recent folders");
    await recent.click();
    await page.getByRole("option",{name:"~/Recent Project"}).click();
    assert.equal(await cwd.inputValue(),"~/Recent Project");
    await button("Cloud").click();
    assert.equal(await cwd.inputValue(),"Unpaired");
    await recent.click();
    await page.getByRole("option",{name:"Unpaired"}).waitFor();
    assert.equal(await page.getByRole("option",{name:"~/Recent Project"}).count(),0);
    await page.keyboard.press("Escape");
    await button("Local").click();
    assert.equal(await cwd.inputValue(),"~/Recent Project");
    assert.equal(recentRequests,1);
    assert.equal(await prompt.inputValue(),"Local draft");
    assert.deepEqual(await page.evaluate(()=>window.picks),["/Users/test","/Users/test"]);
    assert.deepEqual(writes,[]);
    await run.click();
    await cwd.waitFor({state:"detached"});
    assert.deepEqual(writes,[["/api/actions",{action:"launch",agent:"codex",cwd:"~/Recent Project",prompt:"Local draft",where:"tab"}]]);
    await page.getByRole("heading",{name:"Local test 4242"}).waitFor();
    await page.locator('.party-card[data-selected="true"] .profile-trigger .buddy').waitFor();
    assert.equal(await page.locator(".party-card progress").count(),0);
    await button("Close chat: Shared task").waitFor();
    await button("Delete chat: Local test 4242").waitFor();
    const composer=page.locator("section textarea");
    await composer.fill("Local follow-up");
    Object.assign(local[0],{key:"codex:first",sessionId:"first",hasTranscript:true});
    // Let the normal Mac scan notice the first transcript.
    await page.getByText("Local transcript loaded",{exact:true}).waitFor();
    assert.equal(await composer.inputValue(),"Local follow-up");
    await button("Send").click();
    await page.waitForFunction(()=>document.querySelector("section textarea")?.value==="");
    assert.deepEqual(writes[1],["/api/actions",{key:"codex:first",pid:4242,startedAt:local[0].startedAt,
      terminalId:"term-4242",action:"send",text:"Local follow-up",images:[]}]);
    const openLocal=async()=>{
      await button("New task").click();
      await cwd.fill("Unpaired");
      await button("Local").click();
    };
    await openLocal();
    const start=page.getByRole("button",{name:/Start chat/});
    await start.click();
    await cwd.waitFor({state:"detached"});
    assert.deepEqual(writes[2],["/api/actions",{action:"launch",agent:"codex",cwd:"~/Last Project",prompt:"",where:"tab"}]);
    await page.getByRole("heading",{name:"Local test 4243"}).waitFor();
    assert.equal(await composer.inputValue(),"");
    await page.locator('[data-session-key="codex:first"]').click();
    await page.getByRole("heading",{name:"Local test 4242"}).waitFor();
    await composer.fill("Draft for later");
    Object.assign(local[0],{live:false,status:"completed",pid:undefined,terminalId:undefined,launchId:undefined});
    await page.locator('[data-session-key="codex:first"]').waitFor({state:"detached"});
    assert.equal(await composer.inputValue(),"Draft for later");
    await openLocal();
    await cwd.fill("~/Manual");
    releaseHistory();
    await recent.click();
    await page.getByRole("option",{name:"~/Recent Project"}).waitFor();
    await page.keyboard.press("Escape");
    assert.equal(await cwd.inputValue(),"~/Manual");
    await button("Cancel").click();
    await openLocal();
    await recent.click();
    await page.getByRole("option",{name:"~/Recent Project"}).waitFor();
    await page.keyboard.press("Escape");
    assert.equal(await cwd.inputValue(),"");
    assert.ok(await start.isDisabled());
    assert.equal(writes.length,3);
    await page.close();
    console.log("Mac Recent, picker, paired chat, local launch, companion, transcript, draft and local reply passed");
  }
  for (const width of [375, 390, 768, 1280, 1440]) {
    const page = await browser.newPage({viewport: {width, height: 812}, serviceWorkers: "block", reducedMotion: "reduce"});
    page.setDefaultTimeout(10000);
    await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await checkWorkspace(page, origin, width);
    await page.close();
  }
  for (const width of [1280,375]) {
    const page=await browser.newPage({viewport:{width,height:812},serviceWorkers:"block"});
    const errors=[];
    page.on("pageerror",error=>errors.push(error.message));
    page.setDefaultTimeout(10000);
    await page.route("**/*",route=>new URL(route.request().url()).origin===origin ? route.continue() : route.abort());
    await page.goto(origin);
    const button=name=>page.getByRole("button",{name,exact:true});
    if (width<768) await button("Navigation").click();
    await page.getByText("Persistent agents",{exact:true}).first().click();
    await page.getByRole("button",{name:/Forge/}).first().click();
    await page.getByText("Tests failed",{exact:true}).waitFor();
    await button("Agent settings").click();
    await page.getByRole("menuitem", {name:"Profile"}).click();
    const settings = page.getByRole("dialog", {name:"Agent settings"});
    await settings.waitFor();
    await settings.getByLabel("File permissions").scrollIntoViewIfNeeded();
    for (const control of [settings.getByRole("tab", {name:"Profile"}), settings.getByLabel("File permissions"), button("Save changes")]) {
      const rect = await control.boundingBox();
      assert.ok(rect && rect.y >= 0 && rect.y + rect.height <= 812 && rect.x >= 0 && rect.x + rect.width <= width,
        "Profile navigation, permissions and save must fit together");
    }
    await settings.getByRole("button", {name:"Close"}).click();
    await settings.waitFor({state:"detached"});
    await page.getByText("Review findings",{exact:true}).waitFor();
    assert.equal(await page.getByText(/Technical evidence/).isVisible(),false);
    assert.equal(await page.getByText(/verification is pending/).isVisible(),false);
    assert.equal(await button("Retry entire run").isVisible(),false);
    await page.getByText("Show full reply",{exact:true}).click();
    await page.getByText(/Technical evidence/).waitFor();
    await button("Retry entire run").waitFor();
    await page.getByText("Hide details",{exact:true}).click();
    await button("Draft fix").click();
    assert.match(await page.getByLabel("Message",{exact:true}).inputValue(),/fix/);
    const mac=page.getByRole("checkbox",{name:"Mac access",exact:true});
    assert.equal(await mac.isChecked(),true);
    await button("Send message").click();
    const review=page.getByRole("dialog",{name:"Use Mac access for this message?"});
    await review.waitFor();
    for (const name of ["Desktop tools","Edit project directly"]) {
      const option=review.getByRole("checkbox",{name});
      assert.equal(await option.isChecked(),false);
      await option.check();
    }
    assert.equal(await review.getByRole("button",{name:"Allow once"}).isVisible(),true);
    assert.equal(await button("Trust this project").count(),0);
    await review.getByRole("button",{name:"Cancel"}).click();
    await mac.uncheck();
    await button("Send message").click();
    await page.getByRole("dialog",{name:"Review workspace write"}).waitFor();
    await button("Cancel").click();
    await button("Approved folders").click();
    await page.getByRole("button",{name:/Selected/}).click();
    const dialog=page.getByRole("dialog",{name:"Folder access"});
    await dialog.waitFor();
    assert.ok(await dialog.evaluate(element=>{
      const rect=element.getBoundingClientRect();
      return getComputedStyle(element).position==="fixed" && rect.left>=0 && rect.right<=innerWidth &&
        rect.top>=0 && rect.bottom<=innerHeight;
    }),"Folder access dialog must fit inside the viewport");
    assert.ok(await page.evaluate(()=>document.body.scrollWidth<=innerWidth));
    assert.deepEqual(errors,[]);
    await page.keyboard.press("Escape");
    const running={...turn,status:"running",error:"",answer:"",verification:null,
      activity:"12:00:00 UTC  Reading files",trace:"12:00:00 UTC  Codex  Checking the routing rules."};
    const tasks=[task];
    let asked=false, independent=false, stopped=false;
    await page.route("**/api/residents*",route=>{
      const req=route.request();
      if (req.method()==="POST") {
        const op=req.postDataJSON();
        if (op.action==="stop") {
          assert.equal(op.id,running.id);
          stopped=true;
          return route.fulfill({json:{id:agent.id}});
        }
        if (op.action==="send") {
          if (op.independent) {
            assert.equal(op.taskId,task.id);
            assert.equal(op.writeApproval.taskId,op.requestId);
            assert.equal(op.writeApproval.prompt,"Fix the docs too");
            independent=true;
            tasks.push({...task,title:"Docs",id:op.requestId});
            return route.fulfill({json:{id:op.requestId}});
          }
          assert.equal(op.alongside,true);
          assert.equal(op.runner,"exec");
          assert.equal(op.permissions.files,"read");
          assert.equal(op.permissions.mac,undefined);
          asked=true;
          tasks.push({...task,title:"Read-only question",id:"question"});
          return route.fulfill({json:{id:"question"}});
        }
        assert.equal(op.action,"newTask");
        tasks.push({...task,title:op.title,id:"parallel"});
        return route.fulfill({json:{id:"parallel"}});
      }
      if (new URL(req.url()).searchParams.has("view")) return route.fallback();
      return route.fulfill({json:{...data,turns:[running],tasks,
        facts:[{id:"fact",thread:agent.id,text:"Use the release checklist",sourceTurnId:turn.id,revision:0}],
        suggestions:[{sourceTurnId:turn.id,text:"I prefer concise replies."}]}});
    });
    await page.getByText("Checking the routing rules.",{exact:true}).waitFor();
    await button("Agent settings").click();
    await page.getByRole("menuitem",{name:/Memory/}).click();
    await button("Save privately").waitFor();
    await button("Audience").click();
    await button("Apply audience").waitFor();
    await page.keyboard.press("Escape");
    await button("Move draft to new task").click();
    await page.getByRole("button",{name:/Running · General · Reading files/}).waitFor();
    assert.match(await page.getByLabel("Message",{exact:true}).inputValue(),/fix/);
    assert.equal(tasks.length,2);
    await page.getByRole("button",{name:/Running · General · Reading files/}).click();
    await page.getByLabel("Message",{exact:true}).fill("What is our test command?");
    const message=page.getByLabel("Message",{exact:true});
    await message.fill("What about that?");
    await page.getByText(/Which task should handle/).waitFor();
    await message.press("Enter");
    assert.equal(await message.inputValue(),"What about that?");
    await message.fill("Stop");
    await page.getByText("Send stops the active run here.").waitFor();
    await message.press("Enter");
    await page.waitForFunction(()=>document.querySelector('textarea[aria-label="Message"]')?.value==="");
    assert.ok(stopped);
    await message.fill("Use staging instead");
    await page.getByText(/correction will queue/).waitFor();
    await message.fill("Fix the docs too");
    await button("Send message").click();
    const approval=page.getByRole("dialog",{name:/Review workspace write|Use Mac access/});
    await approval.getByText(/Task · /).waitFor();
    await approval.getByRole("button",{name:/Approve and run|Allow once/}).click();
    await page.getByRole("button",{name:/Running · General · Reading files/}).click();
    assert.ok(independent);
    await message.fill("What is our test command?");
    await button("Ask alongside · read only").waitFor();
    await message.press("Enter");
    await page.getByRole("button",{name:/Running · General · Reading files/}).waitFor();
    assert.ok(asked);
    assert.deepEqual(errors,[]);
    console.log("Forge chat and folder controls passed at",width);
    await page.close();
  }
} finally {
  await browser?.close();
  server.close();
  server.closeAllConnections();
  await app.close();
}
process.exitCode=0;
