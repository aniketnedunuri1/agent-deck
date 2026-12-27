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
