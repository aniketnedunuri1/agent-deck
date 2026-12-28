// A Ghostty client for one shared task. The remote worker remains the only
// agent. Nothing typed here is passed to a shell or a second local CLI.
import {createInterface, clearLine, cursorTo} from "node:readline";
import {randomUUID} from "node:crypto";
import {pathToFileURL} from "node:url";
import {isContinuation,routingContext} from "./resident-routing.mjs";

export const clean = value => String(value ?? "").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,"");
export function selectTask(snapshot,row) {
  const agent=snapshot.agents.find(a=>a.id===row.thread);
  const task=snapshot.tasks.find(t=>t.id===row.taskId);
  if(!agent || !task || task.thread!==agent.id || task.archived || snapshot.project!==row.project) throw Error("Project or task unavailable. Reopen it from Agent Deck.");
  const turns=snapshot.turns.filter(t=>t.taskId===task.id && t.thread===agent.id);
  const writable=task.execution!=="local" && !!snapshot.defaultEdits && agent.provider==="codex" &&
    !snapshot.delegations.some(d=>d.childTaskId===task.id);
  return {agent,task,turns,writable};
}

export function message(state,row,prompt,edit) {
  const {agent,task,turns,writable}=state;
  if(task.control && task.control.state!=="agent") throw Error("Manage this task’s control in Agent Deck first.");
  const useDefaultEdits=edit && writable && prompt.toLowerCase()!=="/status";
  return {action:"send",thread:agent.id,taskId:task.id,project:row.project,prompt,requestId:randomUUID(),
    routeRevision:task.routeRevision,execution:task.execution,runner:"exec",reasoning:task.reasoning,controlRevision:task.control?.revision,
    expectedRoutes:[{id:agent.id,provider:agent.provider,model:agent.model}],
    expectedContext:isContinuation(prompt) ? routingContext(task,turns.find(t=>t.id===task.latestTurnId)).version : undefined,
    useDefaultEdits,permissions:{config:"isolated",files:useDefaultEdits?"write":"read",mcp:"restricted",servers:[]}};
}

async function main(origin,taskId) {
  const url=new URL(origin);
  if (url.protocol!=="https:" || !url.hostname.endsWith(".ts.net") || url.origin!==origin) throw Error("Invalid Deck host.");
  async function request(params,body) {
    const response=await fetch(origin+"/api/residents?"+new URLSearchParams(params),{
      method:body?"POST":"GET",redirect:"error",signal:AbortSignal.timeout(15000),
      headers:{"x-agent-deck":"1","content-type":"application/json"},
      body:body && JSON.stringify(body)
    });
    const result=await response.json();
    if (!response.ok) throw Error(result.error || "Check the private Deck connection.");
    return result;
  }
  const dashboard=await request({view:"dashboard"});
  const row=dashboard.rows.find(r=>r.taskId===taskId);
  if (!row) throw Error("Task unavailable.");
  const project=dashboard.projects.find(p=>p.folder===row.project)?.name;
  const read=async()=>selectTask(await request({thread:row.thread,project:row.project}),row);
  let state=await read(), edits=state.writable;
  const name=clean(row.label || (row.general ? row.owner : row.owner+" · "+row.title)).replace(/\s+/g," ");
  process.stdout.write("\x1b]2;Deck · "+name.slice(0,80)+"\x07");
  console.log("\x1b[1;36m"+name+"\x1b[0m  ·  "+clean(project)+"  ·  Shared Agent Deck");
  console.log("Enter sends a message.  /status  /read  /edit  /quit");
  const rl=createInterface({input:process.stdin,output:process.stdout,historySize:0});
  let closed=false,busy=false,offline=false,sending=false,revision=0;
  const last=new Map();
  function output(text) {
    clearLine(process.stdout,0);
    cursorTo(process.stdout,0);
    console.log(clean(text));
  }
  function show() {
    const current=state.turns.slice(-8);
    for (const turn of current) {
      const stamp=turn.status+"|"+turn.activity;
      if (last.get(turn.id)===stamp) continue;
      if (!last.has(turn.id)) output("\nYou › "+turn.prompt);
      last.set(turn.id,stamp);
      output(turn.answer || turn.error || turn.activity?.split("\n").at(-1) || turn.status);
    }
    rl.setPrompt(edits && state.writable ? "Edit › " : "Read only › ");
    rl.prompt(true);
  }
  show();
  const timer=setInterval(async()=>{
    if (busy || closed || sending) return;
    const current=revision;
    busy=true;
    try {
      const next=await read();
      if (current!==revision || closed) return;
      if(next.task.routeRevision!==state.task.routeRevision || next.agent.provider!==state.agent.provider || next.agent.model!==state.agent.model) {
        output("Agent changed. Reopen this task in Agent Deck.");
        return rl.close();
      }
      state=next;
      if (!closed) {
        if (offline) output("Reconnected.");
        offline=false;
        show();
      }
    } catch {
      if (!closed && !offline) {output("Disconnected. Retrying…");rl.prompt(true);}
      offline=true;
    } finally { busy=false; }
  },3000);
  rl.on("close",()=>{closed=true;clearInterval(timer);});
  rl.on("SIGINT",()=>rl.close());
  rl.on("line",async line=>{
    const prompt=line.trim();
    if(prompt==="/quit") return rl.close();
    if(sending) {output("Still sending. This line was not sent.");return;}
    if(prompt==="/read" || prompt==="/edit") {edits=prompt==="/edit" && state.writable;show();return;}
    if(!prompt) return rl.prompt();
    sending=true;
    revision++;
    try {
      await request({},message(state,row,prompt,edits));
      if (!closed) {
        try { state=await read(); } catch { output("Sent. Waiting for connection."); }
      }
    } catch(error) { output("Send unconfirmed. Check the chat before retrying. "+error.message); }
    finally { sending=false; if(!closed) show(); }
  });
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  main(...process.argv.slice(2)).catch(e=>{console.error(clean(e.message));process.exitCode=1;});
