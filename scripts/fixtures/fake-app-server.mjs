#!/usr/bin/env node
// Symlink this file as "codex" inside a disposable bin directory. Each child
// reads its own controls once, so a stopped child can't alter the next run.
import {randomUUID} from "node:crypto";
import {appendFileSync, existsSync, readFileSync, writeFileSync} from "node:fs";
import {basename, dirname, join} from "node:path";
import {createInterface} from "node:readline";

if (basename(process.argv[1])!=="codex") throw Error("Run only through the fake codex launcher.");
const bin=dirname(process.argv[1]);
const log=record=>appendFileSync(join(bin,"native-calls.jsonl"),JSON.stringify({pid:process.pid,...record})+"\n");
const controls=join(bin,"native-mode.json");
const {mode,models,checkpoint,footer,command="npm test",account={type:"chatgpt",email:"tester@example.invalid",planType:"plus",workspaceName:"Fixture"}}=
  existsSync(controls) ? JSON.parse(readFileSync(controls,"utf8")) : {};
const args=process.argv.slice(2);
log({method:"spawn",args,personalMarkers:["skills","plugins"].filter(kind=>
  existsSync(join(process.env.CODEX_HOME,kind,"fixture","marker")) || existsSync(join(process.env.HOME,".agents",kind,"fixture","marker")))});
if (!args.includes("app-server") || process.env.OPENAI_API_KEY || process.env.DECK_MODEL_KEY) process.exit(1);

const send=message=>process.stdout.write(JSON.stringify(message)+"\n");
const result=(id,value)=>send({id,result:value});
const event=(method,params)=>send({method,params});
const fail=id=>send({id,error:{code:-32600,message:"thread not found: PRIVATE_FIXTURE_DATA"}});
const turnId=randomUUID();
const tokens={inputTokens:31,outputTokens:8,totalTokens:39,reasoningOutputTokens:1,cachedInputTokens:0,cacheWriteInputTokens:0};
let threadId,cwd,sandbox,experimentalApi;
const approvals=new Set();
function complete(text="Simulated response") {
  const item={type:"agentMessage",id:"answer",text,phase:"final_answer"};
  event("item/completed",{threadId,turnId,item});
  // Late events from a different turn must not replace the current answer.
  event("item/completed",{threadId,turnId:"stale",item:{...item,text:"PRIVATE_FIXTURE_DATA"}});
  event("turn/completed",{threadId,turn:{id:turnId,status:"completed",items:[item],error:null}});
}

for await (const line of createInterface({input:process.stdin})) {
  const message=JSON.parse(line);
  const {method,id,params}=message;
  log(method==="account/login/start" ? {id,method,params:{type:params.type}} : message);
  if (approvals.delete(id)) {
    if (approvals.size) continue;
    if (mode==="checkpointFailed") {
      event("turn/completed",{threadId,turn:{id:turnId,status:"failed",items:[],error:null}});
    } else if (mode==="checkpointHold") {
      event("item/started",{threadId,turnId,item:{type:"commandExecution",command:"git status",id:"progress"}});
    } else if (mode==="checkpointRace") {
      while (!existsSync(join(bin,"checkpoint-release"))) await new Promise(resolve=>setTimeout(resolve,10));
      complete();
    } else complete();
    continue;
  }
  switch (method) {
    case "initialize":
      experimentalApi=params.capabilities?.experimentalApi===true;
      result(id,{userAgent:"codex/0.180.0 (fixture)",codexHome:process.env.CODEX_HOME});
      break;
    case "initialized": break;
    case "account/login/start":
      if (!experimentalApi || mode==="unsupportedLogin") {
        send({id,error:{code:-32600,message:"account/login/start.chatgptAuthTokens requires experimentalApi capability"}});
        break;
      }
      if (params.type==="chatgptAuthTokens" && params.accessToken && params.chatgptAccountId) {
        result(id,{type:"chatgptAuthTokens"});
      } else fail(id);
      break;
    case "account/read":
      if (mode==="accountUnavailable") { fail(id); break; }
      result(id,{account,requiresOpenaiAuth:true,workspaceRouting:{
        chatgptAccountId:mode==="wrongWorkspace" ? "other" : "workspace",
      }});
      break;
    case "model/list": {
      if (mode==="noCatalog") { fail(id); break; }
      const data=models ?? ["mock-default","mock-model","mock-personal","local-default"].map((model,index)=>({
        model,isDefault:index===0,defaultReasoningEffort:"medium",
        supportedReasoningEfforts:["low","medium","high"].map(reasoningEffort=>({reasoningEffort})),
      }));
      if (mode==="paged") {
        if (params.cursor==null) result(id,{data:data.slice(0,1),nextCursor:"page-two"});
        else if (params.cursor==="page-two") result(id,{data:data.slice(1),nextCursor:null});
        else fail(id);
      } else result(id,{data,nextCursor:null});
      break;
    }
    case "thread/start":
    case "thread/resume":
      if (mode==="missing" && method==="thread/resume") { fail(id); break; }
      threadId=params.threadId ?? randomUUID();
      cwd=params.cwd;
      sandbox=params.permissions==="deck" || params.sandbox==="workspace-write"
        ? {type:"workspaceWrite",writableRoots:[],networkAccess:false,excludeTmpdirEnvVar:true,excludeSlashTmp:true}
        : {type:"readOnly",networkAccess:false};
      if (params.permissions==="personal") sandbox={type:"workspaceWrite",writableRoots:[join(bin,"extra")],
        networkAccess:true,excludeTmpdirEnvVar:false,excludeSlashTmp:true};
      if (mode==="insecure") sandbox.networkAccess=true;
      if (mode==="extraWritable") sandbox.writableRoots=[bin];
      result(id,{
        thread:{id:threadId,cwd,status:{type:"idle"},turns:[]},cwd,model:params.model || "mock-default",
        runtimeWorkspaceRoots:mode==="missingRoots" ? undefined : mode==="extraRoot" ? [cwd,bin] : [cwd],
        activePermissionProfile:mode==="missingProfile" ? null :
          {id:mode==="wrongProfile" ? ":workspace" : params.permissions,
            extends:mode==="inheritedProfile" ? ":workspace" : mode==="partialProfile" ? undefined : null},
        modelProvider:"openai",approvalPolicy:params.approvalPolicy,
        approvalsReviewer:mode==="wrongReviewer" ? "auto_review" : params.approvalsReviewer,sandbox,reasoningEffort:"medium",
      });
      break;
    case "turn/start": {
      if (!threadId || threadId!==params.threadId) { fail(id); break; }
      const turn={id:turnId,status:"inProgress",items:[]};
      result(id,{turn});
      event("turn/started",{threadId,turn});
      if (mode==="disconnect") process.exit(1);
      if (mode==="contextWindowExceeded" || mode==="usageLimitExceeded") {
        const error={codexErrorInfo:mode,message:"PRIVATE_FIXTURE_DATA"};
        event("turn/completed",{threadId,turn:{...turn,status:"failed",error}});
        break;
      }
      if (mode==="compact") {
        event("item/completed",{threadId,turnId,item:{type:"contextCompaction",id:"compaction"}});
      }
      const input=params.input.map(p=>p.text).join("\n").trim().split("\n").at(-1);
      const edit=input.match(/\[fixture:write ([\w-]+)\]/);
      if (edit && sandbox.type==="workspaceWrite" && cwd.includes("/worktrees/")) {
        writeFileSync(join(cwd,"native-edit.txt"),edit[1]+"\n");
      }
      event("thread/tokenUsage/updated",{threadId,turnId,tokenUsage:{total:tokens,last:tokens,modelContextWindow:8192}});
      if (checkpoint) {
        for (const [index,patch] of checkpoint.entries()) {
          const id="tool-"+index;
          approvals.add(id);
          send({method:"item/tool/call",id,params:{threadId,turnId,callId:id,tool:"update_task_checkpoint",...patch}});
        }
        break;
      }
      if (footer) {
        const tag=params.input[0].text.match(/DECK_CHECKPOINT_[0-9a-f-]+ /)?.[0];
        complete("Simulated response\n"+(tag ?? "missing-tag ")+JSON.stringify(footer));
        break;
      }
      if (mode==="hold" || input.endsWith("[fixture:hold]")) {
        event("item/started",{threadId,turnId,item:{type:"commandExecution",command:"git status",id:"progress"}});
        break;
      }
      if (mode==="answerTiming") {
        const delta=(itemId,delta)=>event("item/agentMessage/delta",{threadId,turnId,itemId,delta});
        event("item/started",{threadId,turnId,item:{type:"agentMessage",phase:"commentary",id:"note"}});
        delta("note","PRIVATE_FIXTURE_DATA");
        event("item/started",{threadId,turnId,item:{type:"agentMessage",phase:"final_answer",id:"answer"}});
        delta("note","PRIVATE_FIXTURE_DATA");
        delta("answer"," ");
        event("item/started",{threadId,turnId,item:{type:"commandExecution",command:"git status",id:"progress"}});
        while (!existsSync(join(bin,"release-delta"))) await new Promise(resolve=>setTimeout(resolve,10));
        delta("answer","Simulated");
        while (!existsSync(join(bin,"release-completion"))) await new Promise(resolve=>setTimeout(resolve,10));
        delta("answer"," response");
        complete();
        break;
      }
      if (mode==="trace") {
        const message={type:"agentMessage",phase:"commentary",text:"Checking the routing rules."};
        const stale={...message,text:"Stale update"};
        event("item/completed",{threadId,turnId:"wrong",item:stale});
        event("item/completed",{threadId:"wrong",turnId,item:stale});
        const test={type:"commandExecution",id:"test",cwd,command:"/bin/zsh -c 'npm test'"};
        event("item/started",{threadId,turnId,item:test});
        for (const item of [message,{...message,text:"FAKE_ACCESS_TOKEN"},
          {...message,text:"api_key=shouldNeverAppear"},{type:"reasoning",text:"Hidden reasoning"},
          {type:"commandExecution",command:"echo shouldNeverAppear",exitCode:1},
          {type:"commandExecution",command:"rg shouldNeverAppear",commandActions:[
            {type:"search",query:"shouldNeverAppear",path:join(cwd,"src")},{type:"read",path:"/etc/passwd"}],exitCode:0},
          {type:"fileChange",status:"completed",changes:[
            {path:join(cwd,"lib/example.ts"),diff:"private patch"},
            {path:"../outside.js"},{path:join(cwd,".env")}]},
          {...test,exitCode:0,aggregatedOutput:"PRIVATE_FIXTURE_DATA\nℹ pass 42\nℹ fail 0\n"}]) {
          event("item/completed",{threadId,turnId,item});
        }
        complete();
        break;
      }
      if (mode==="testEvidence") {
        const item={type:"commandExecution",id:"suite",cwd,command};
        event("item/started",{threadId,turnId,item});
        event("item/completed",{threadId,turnId,item:{...item,exitCode:0}});
        complete();
        break;
      }
      if (mode==="desktop") {
        approvals.add("desktop");
        send({method:"mcpServer/elicitation/request",id:"desktop",params:{threadId,turnId,mode:"form",
          serverName:"codex_apps",message:"Use calendar?",requestedSchema:{type:"object",properties:{}}}});
        break;
      }
      if (mode==="command" || mode==="commandDisconnect" || mode==="unsafeCommand") {
        approvals.add("cmd");
        send({method:"item/commandExecution/requestApproval",id:"cmd",
          params:{kind:"command",threadId,turnId,itemId:"run",environmentId:"local",cwd,command:mode==="unsafeCommand" ? "npm test && git push" : command}});
        if (mode==="commandDisconnect") setTimeout(()=>process.exit(1),200);
        break;
      }
      if (mode==="approvals") {
        for (const type of ["commandExecution","fileChange","permissions","mcp"]) {
          approvals.add(type);
          const request=type==="mcp" ? "mcpServer/elicitation/request" : "item/"+type+"/requestApproval";
          send({method:request,id:type,params:{threadId,turnId,itemId:type,reason:"PRIVATE_FIXTURE_DATA"}});
        }
      } else complete();
      break;
    }
    case "turn/interrupt":
      result(id,{});
      event("turn/completed",{threadId,turn:{id:turnId,status:"interrupted",items:[],error:null}});
      break;
    default:
      if (id!=null) fail(id);
  }
}
