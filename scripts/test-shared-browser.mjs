// Run after next build. Both clients, the queue, and the outbound protocol
// are real. Only the provider is simulated, with a disposable project root.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright-core";
import next from "next";
import { runOutbound } from "./resident-outbound.mjs";

const root=realpathSync(mkdtempSync(join(tmpdir(),"shared-deck-")));
const dir=name=>{const path=join(root,name);mkdirSync(path);return path;};
const project=dir("Sample app");
writeFileSync(join(project,"README.md"),"blue");
writeFileSync(join(project,".env"),"do not upload");
writeFileSync(join(project,".gitignore"),"private.txt");
writeFileSync(join(project,"private.txt"),"ignored");
delete process.env.DECK_LOGIN;
delete process.env.DECK_HOST;
Object.assign(process.env,{DECK_WORKSPACE:dir("Main"),DECK_PROJECTS_DIR:dir("projects"),DECK_PREVIEW:"1",
  DECK_RESIDENTS_DIR:dir("state"),DECK_MANAGED_WORKER:"1",DECK_OUTBOUND_WORKER:"1",
  DECK_WORKER_TOKEN_FILE:join(root,"token")});
writeFileSync(process.env.DECK_WORKER_TOKEN_FILE,randomBytes(32).toString("base64url"),{mode:0o600});
const app=next({dev:false,hostname:"127.0.0.1"});
const server=createServer(app.getRequestHandler());
const stop=new AbortController(), errors=[], calls=[];
let browser,worker;
process.exitCode=1;
const button=(page,name)=>page.getByRole("button",{name,exact:true}).first();
async function send(page,text,edit=false) {
  await page.getByRole("textbox",{name:/^Message( Codex)?$/}).fill(text);
  if (edit) await page.getByLabel("Allow edits").check();
  await page.getByRole("button",{name:/^Send( message)?$/}).click();
  if (edit) await button(page,"Approve and run").click();
}
try {
  await app.prepare();
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const origin="http://127.0.0.1:"+server.address().port;
  const headers={"x-agent-deck":"1"};
  assert.equal((await fetch(origin+"/api/cloud",{headers})).status,403);
  assert.equal((await fetch(origin+"/api/projects",{method:"POST",headers:{...headers,origin:"https://other.example"}})).status,403);
  worker=runOutbound({env:{...process.env,DECK_WORKER_URL:origin},tickMs:150,signal:stop.signal,
    availableMemory:()=>2**32,runTurn:async input=>{
      input.verifyLaunch();
      calls.push(input);
      await sleep(500);
      return "Reply number "+calls.length;
    }}).catch(e=>{errors.push(e.message);});
  browser=await chromium.launch({headless:true,chromiumSandbox:true,
    ...(process.env.CHROME_BIN ? {executablePath:process.env.CHROME_BIN} : {channel:"chrome"})});
  async function client(width) {
    const page=await browser.newPage({viewport:{width,height:812},serviceWorkers:"block"});
    page.setDefaultTimeout(12000);
    page.on("pageerror",e=>errors.push(e.message));
    page.on("response",r=>{if(r.status()>=400)console.error(r.status(),new URL(r.url()).pathname);});
    page.on("request",r=>{
      if (/^\/api\/(sessions|meta|missions|teams|cloud|actions)$/.test(new URL(r.url()).pathname))
        errors.push("Unexpected desktop endpoint "+r.url());
    });
    await page.goto(origin);
    await page.getByText("Cloud online").waitFor({state:"attached"});
    await page.locator(".deck.party .skyline").waitFor();
    await page.getByLabel("Filter sessions").waitFor();
    return page;
  }
  const laptop=await client(1280);
  const phone=await client(375);
  await button(laptop,"New task").first().click();
  await laptop.getByLabel("Recent folders").waitFor();
  await button(laptop,"Browse").waitFor();
  await laptop.getByLabel("Add Reviewer").check();
  await laptop.getByLabel("Team task",{exact:true}).waitFor();
  await laptop.getByLabel("Add Reviewer").uncheck();
  if (process.env.DECK_SCREENSHOTS) await laptop.screenshot({animations:"disabled",path:"dist/qa/task-mac.png"});
  await button(laptop,"New project").click();
  await laptop.locator("input[type=file]").setInputFiles(project);
  await button(laptop,"Import project").click();
  await laptop.waitForFunction(()=>document.querySelector("#cwd")?.value==="Sample app");
  const folder=join(process.env.DECK_PROJECTS_DIR,"Sample app");
  assert.equal(readFileSync(join(folder,"README.md"),"utf8"),"blue");
  for (const name of [".env","private.txt"]) assert.throws(()=>readFileSync(join(folder,name)));
  await laptop.getByLabel("First message (optional)").fill("Check the README");
  await laptop.getByRole("button",{name:/Run task/}).click();
  await button(laptop,"Open terminal").waitFor();
  assert.equal(await laptop.getByLabel("Conversation views").count(),0);
  await button(laptop,"Agent graph").waitFor();
  await laptop.getByText("Check the README",{exact:true}).first().waitFor();
  if (process.env.DECK_SCREENSHOTS) await laptop.screenshot({path:"dist/qa/classic-mac.png"});
  await laptop.close();
  await phone.locator(".session-folder .party-row").filter({hasText:"Chat 1"}).waitFor();
  assert.equal(await phone.locator(".party-row").count(),1);
  assert.equal(await phone.evaluate(()=>document.body.scrollWidth<=innerWidth),true);
  await phone.locator(".session-folder .party-row").filter({hasText:"Chat 1"}).click();
  await phone.getByText("Check the README",{exact:true}).first().waitFor();
  await phone.getByText("Reply number 1",{exact:false}).first().waitFor();
  await send(phone,"Edit the file",true);
  await phone.getByText("Reply number 2",{exact:false}).first().waitFor();
  assert.equal(calls[1].agent.folder,folder);
  assert.equal(calls[1].turn.permissions.files,"write");
  assert.equal(calls[1].history[0].answer,"Reply number 1");
  assert.equal(await phone.evaluate(()=>document.body.scrollWidth<=innerWidth),true);
  if (process.env.DECK_SCREENSHOTS) await phone.screenshot({path:"dist/qa/classic-phone.png"});
  await button(phone,"Open terminal").click();
  await button(phone,"Back to chat").click();
  await button(phone,"Close").click();
  await button(phone,"Companion Dex").click();
  await phone.getByText("2 completed turns").waitFor();
  await phone.getByText("Confirm a milestone").click();
  await phone.getByLabel("Milestone reference").fill("QA-1");
  await button(phone,"Confirm +25 XP").click();
  await phone.locator(".dex-profile strong").filter({hasText:/^45 XP$/}).waitFor();
  const secondDeck=await client(1200);
  await button(secondDeck,"Companion Dex").click();
  await secondDeck.locator(".dex-profile strong").filter({hasText:/^45 XP$/}).waitFor();
  await secondDeck.close();
  await phone.keyboard.press("Escape");
  await button(phone,"New task").click();
  await phone.getByLabel("Add Reviewer").waitFor();
  if (process.env.DECK_SCREENSHOTS) await phone.screenshot({animations:"disabled",path:"dist/qa/task-phone.png"});
  await button(phone,"Cancel").click();
  await button(phone,"Navigation").click();
  await button(phone,"Persistent agents").click();
  await phone.locator("select[aria-label=Project] option:checked").filter({hasText:"Sample app"}).waitFor({state:"attached"});
  await button(phone,"New agent").click();
  await phone.locator("#agent-name").fill("Atlas");
  await button(phone,"Create agent").click();
  await button(phone,"New task").click();
  await phone.locator("#task-title").fill("Check colors");
  await button(phone,"Create task").click();
  await send(phone,"What color?");
  await phone.getByText("Reply number 3",{exact:false}).first().waitFor();
  const second=await client(1280);
  await second.locator(".party-row").filter({hasText:"Chat 1"}).waitFor();
  assert.equal(await second.locator(".party-row").count(),1);
  await second.getByRole("button",{name:/Rename session:/}).first().click();
  await second.getByLabel("Session name").fill("Colors");
  await button(second,"Save").click();
  await second.locator(".party-row").filter({hasText:"Colors"}).waitFor();
  second.once("dialog",dialog => dialog.accept());
  await button(second,"Close chat: Colors").click();
  await second.locator(".party-row").waitFor({state:"detached"});
  await second.getByRole("button",{name:/All sessions/}).click();
  await second.locator(".party-row").filter({hasText:"Colors"}).click();
  await second.getByText("Reply number 2",{exact:true}).waitFor();
  await button(second,"Close").click();
  await button(second,"Persistent agents").click();
  await second.getByRole("button",{name:/Check colors/}).first().click();
  await second.getByText("Reply number 3",{exact:false}).first().waitFor();
  await send(second,"Check again");
  await second.getByText("Reply number 4",{exact:false}).first().waitFor();
  assert.equal(calls[3].task.id,calls[2].task.id);
  assert.equal(calls[3].agent.folder,folder);
  assert.equal(calls[3].history[0].answer,"Reply number 3");
  assert.deepEqual(errors,[]);
  console.log("Shared regular chat, folder import, edit approval and persistent task passed on laptop and phone.");
  process.exitCode=0;
} catch(error) {
  console.error(error,errors);
  for (const page of browser?.contexts().flatMap(c=>c.pages()) ?? []) console.error((await page.locator("body").innerText()).slice(0,1000));
} finally {
  stop.abort(); await worker;
  await browser?.close();
  server.closeAllConnections();server.close();
  await app.close();
  rmSync(root,{recursive:true,force:true});
}
