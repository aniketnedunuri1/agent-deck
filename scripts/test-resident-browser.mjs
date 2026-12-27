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
  folder,projects:[folder],access:[access],dailyLimit:null,runsToday:1};
const task={id:"demo",thread:agent.id,title:"General",general:1,control:{state:"agent",revision:0},
  objective:"",progress:"",reasoning:"auto",latestTurnId:null};
const turn={id:"failed",taskId:task.id,thread:agent.id,agent:agent.id,permissions,runner:"native",
  provider:"codex",source:"user",prompt:"Run checks",answer:"Review findings",status:"failed",trace:"npm test",
  activity:"Checking",createdAt:Date.now(),verification:{status:"failed",summary:"Check failed",output:"fixture"}};
const data={personal:{model:"fixture",effort:"medium",servers:[]},agents:[agent],settings:{cliOnly:true},
  host:{},project:folder,tasks:[task],rooms:[],delegations:[],turns:[turn],facts:[],capacity:{},online:true};
const app=next({dev:false,hostname:"127.0.0.1"});
const handle=app.getRequestHandler();
const server=createServer((req,res)=>{
  const url=new URL(req.url,"http://127.0.0.1");
  if (!url.pathname.startsWith("/api/")) return handle(req,res);
  res.setHeader("Content-Type","application/json");
  if (url.pathname==="/api/residents" && !url.searchParams.has("view")) return res.end(JSON.stringify(data));
  if (url.pathname==="/api/meta") return res.end(JSON.stringify({installed:[],recentDirs:[],home:""}));
  res.writeHead(404).end("{}");
});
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
    page.setDefaultTimeout(10000);
    await page.route("**/*",route=>new URL(route.request().url()).origin===origin ? route.continue() : route.abort());
    await page.goto(origin);
    const button=name=>page.getByRole("button",{name,exact:true});
    if (width<768) await button("Navigation").click();
    await page.getByText("Persistent agents",{exact:true}).first().click();
    await page.getByRole("button",{name:/Forge/}).first().click();
    await page.getByText("Tests failed",{exact:true}).waitFor();
    await button("Draft fix").click();
    assert.match(await page.locator("textarea").first().inputValue(),/fix/);
    await button("Approved folders").click();
    await page.getByRole("button",{name:/Selected/}).click();
    await page.getByText("Folder access",{exact:true}).waitFor();
    assert.ok(await page.evaluate(()=>document.body.scrollWidth<=innerWidth));
    console.log("Forge chat and folder controls passed at",width);
    await page.close();
  }
} finally {
  await browser?.close();
  server.close();
  server.closeAllConnections();
  await app.close();
}
