// One private stdio process per attempt. The durable unit is the Codex
// thread, never a shared daemon or a terminal. Protocol checked on 0.180.0.
import path from "node:path";
import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { commandKind, workLabel, ProviderLimitError } from "./agent-runner.mjs";
import { prepareSkills } from "./resident-skills.mjs";
import { taskCheckpoint } from "./resident-checkpoint.mjs";
import { desktopProfileFor, redactSecrets, taskPermissions, macPermissions } from "./resident-codex.mjs";

const disconnected = "Codex App Server disconnected. Review the task before retrying.";
const login = "Native Codex requires an active ChatGPT CLI login. Renew it on the worker.";
const loginProtocol = "Codex rejected the native ChatGPT sign-in request. Check App Server compatibility. No prompt was sent.";
const accountCheck = "Codex could not verify the ChatGPT workspace. Check the worker’s connection and account. No prompt was sent.";
const malformed = "Unexpected Codex App Server response. Check CLI compatibility.";

// Never propagate stderr, JSON parse diagnostics or RPC error messages.
// They may contain command output, login information or thread history.
async function* messages(stream) {
  let pending="";
  stream.setEncoding("utf8");
  for await (const chunk of stream) {
    pending+=chunk;
    let end;
    while ((end=pending.indexOf("\n"))>=0) {
      const line=pending.slice(0,end);
      pending=pending.slice(end+1);
      if (!line.trim()) continue;
      let message;
      try { message=JSON.parse(line); } catch { throw Error(malformed); }
      if (!message || typeof message!=="object" || Array.isArray(message)) throw Error(malformed);
      yield message;
    }
    if (pending.length>8*1024*1024) throw Error(malformed);
  }
  throw Error(disconnected);
}

function deny({id,method}) {
  switch(method) {
    case "item/commandExecution/requestApproval":
    case "item/fileChange/requestApproval": return {id,result:{decision:"decline"}};
    case "item/permissions/requestApproval": return {id,result:{permissions:{},scope:"turn"}};
    case "mcpServer/elicitation/request": return {id,result:{action:"decline",content:null,_meta:null}};
    case "applyPatchApproval":
    case "execCommandApproval": return {id,result:{decision:"abort"}};
    default: return {id,error:{code:-32601,message:"Unsupported background request"}};
  }
}

function failure(error, fallback) {
  const info=error?.codexErrorInfo ?? error?.data?.codexErrorInfo;
  if (["usageLimitExceeded","rateLimitExceeded","sessionBudgetExceeded"].includes(info)) {
    return new ProviderLimitError();
  }
  if (info==="contextWindowExceeded") return Error("Codex context window exhausted. Start a fresh thread from the checkpoint.");
  if (info==="unauthorized") return Error(login);
  return Error(fallback);
}

// Match the complete app-server rendering. Never interpret shell syntax or
// use the activity classifier to authorize commands or attest test runs.
const suites=new Set(["npm test","npm run test:agents","node --test"]);
const checks=new Set([...suites,"npm run build","npm run lint","npx tsc --noEmit"]);
function exactCheck(command) {
  if (typeof command!=="string" || command.length>128) return;
  const inner=/^\/bin\/(?:zsh|bash|sh) -l?c '([^']+)'$/.exec(command)?.[1] ?? command;
  if (checks.has(inner)) return inner;
}

// Display only a complete, local command. Never request consent for an
// altered/redacted command, terminal input, a managed network request or a
// different turn. Policy amendments are never sent back to the server.
function reviewable({id,params},threadId,turnId,cwd,token) {
  const command=params?.command;
  return params?.threadId===threadId && params.turnId===turnId &&
    (Number.isSafeInteger(id) || (typeof id==="string" && id.length>0)) &&
    params.kind==="command" && typeof params.itemId==="string" && params.itemId &&
    (params.environmentId==null || params.environmentId==="local") && params.cwd===cwd &&
    params.networkApprovalContext==null && params.proposedNetworkPolicyAmendments==null &&
    typeof command==="string" && command.trim() && command.length<=4096 &&
    !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(command+cwd) &&
    exactCheck(command) &&
    !command.includes(token) && redactSecrets(command)===command &&
    !/\b(?:password|token|secret|api[_-]?key|credential)s?\b|:\/\/[^/\s]+@/i.test(command);
}

// Compare only visible models on the authenticated App Server. No inference,
// client-provided catalog, cross-account cache or second attempt.
async function selectModel(request, pinned, effort, token) {
  const problem="Cannot verify the Codex model list for this account. No prompt was sent.";
  const models=new Map();
  let cursor;
  for (let page=0; page<10; page++) {
    const {data,nextCursor}=await request("model/list",{cursor,limit:100,includeHidden:false},problem);
    if (!Array.isArray(data) || data.length>100) throw Error(problem);
    for (const item of data) {
      if (item?.hidden) continue;
      const model=item?.model;
      if (typeof model!=="string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(model) ||
          model.includes(token) || redactSecrets(model)!==model || models.has(model)) throw Error(problem);
      models.set(model,item);
    }
    if (nextCursor==null) break;
    if (typeof nextCursor!=="string" || !nextCursor || page===9) throw Error(problem);
    cursor=nextCursor;
  }
  const eligible=[...models.values()].filter(item=>!effort ||
    (Array.isArray(item.supportedReasoningEfforts) &&
      item.supportedReasoningEfforts.some(option=>option?.reasoningEffort===effort)));
  // Keep the account default when possible. For a new, unpinned session
  // prefer an exact effort match, then the account's listing order.
  const selected=pinned ? eligible.find(item=>item.model===pinned) :
    eligible.find(item=>item.isDefault===true) ||
    (effort && (eligible.find(item=>item.defaultReasoningEffort===effort) || eligible[0]));
  if (!selected) throw Error("Selected model or effort unavailable for this Codex account. Review the profile and task reasoning. No prompt was sent.");
  return {model:selected.model, count:eligible.length};
}

function checkThread(result, previous, cwd, model, write, approval, mac) {
  const {thread, sandbox, runtimeWorkspaceRoots}=result;
  const safe = mac
    ? sandbox?.type==="workspaceWrite" && sandbox.excludeSlashTmp===true && sandbox.excludeTmpdirEnvVar===!mac.tmp &&
      Array.isArray(sandbox.writableRoots) && sandbox.writableRoots.every(root=>root===cwd || mac.roots.includes(root)) &&
      mac.roots.every(root=>sandbox.writableRoots.includes(root))
    : write
    ? sandbox?.type==="workspaceWrite" && sandbox.excludeTmpdirEnvVar===true && sandbox.excludeSlashTmp===true &&
      Array.isArray(sandbox.writableRoots) && sandbox.writableRoots.every(root=>root===cwd)
    : sandbox?.type==="readOnly" && sandbox.writableRoots===undefined;
  if (!safe || sandbox.networkAccess!==!!mac || result.approvalPolicy!==approval.approvalPolicy ||
      (approval.approvalsReviewer && result.approvalsReviewer!==approval.approvalsReviewer) ||
      result.cwd!==cwd || thread?.cwd!==cwd || !Array.isArray(runtimeWorkspaceRoots) ||
      runtimeWorkspaceRoots.length!==1 || runtimeWorkspaceRoots[0]!==cwd) {
    throw Error("Codex sandbox or workspace mismatch. No prompt was sent.");
  }
  if (result.modelProvider!=="openai" || !result.model || typeof result.model!=="string" ||
      (model && model!==result.model) || (thread.modelProvider && thread.modelProvider!=="openai")) {
    throw Error("Codex model or provider mismatch. No prompt was sent.");
  }
  if (typeof thread.id!=="string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(thread.id) ||
      (previous && previous!==thread.id) || thread.ephemeral || thread.status?.type!=="idle") {
    throw Error("Codex thread unavailable or busy. Check the task before continuing.");
  }
}

// A display-only projection of matching App Server items. Never persist raw
// RPCs, command arguments, output, patch contents, chain of thought or deltas.
function traceItem(item,completed,cwd,credentials) {
  const privateText = text => text.includes(credentials.accessToken) ||
    text.includes(credentials.chatgptAccountId) || redactSecrets(text)!==text ||
    /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]|password|passwd|secret|token|private|credential|api[_-]?key|authorization|bearer|cookie|\.env\b|\.npmrc|auth\.json|[\w-]{32}/iu.test(text);
  function relative(file) {
    if (typeof file!=="string" || file.length>4096) return;
    const name=path.relative(cwd,path.resolve(cwd,file));
    if (name && name.length<=240 && !privateText(name) && !name.startsWith("..") && !path.isAbsolute(name) &&
        !/(?:^|\/)\.|[\\:=@]|\.(?:pem|key|p12|pfx)$/i.test(name)) return name;
  }
  if (item?.type==="contextCompaction") return completed ? "Context compacted" : "Compacting context";
  if (item?.type==="agentMessage" && completed && item.phase==="commentary" && typeof item.text==="string") {
    const text=item.text.replace(/\s+/g," ").trim();
    if (!text || privateText(text) || /[=@]|:\/\/|(?:^|\s)[~\/]|DECK_CHECKPOINT/i.test(text)) return;
    return "Codex  "+(text.length>480 ? text.slice(0,479)+"…" : text);
  }
  if (item?.type==="fileChange" && Array.isArray(item.changes)) {
    const paths=item.changes.slice(0,6).map(change=>relative(change?.path)).filter(Boolean);
    const action=!completed ? "Editing" : item.status==="completed" ? "Edited" : "Edit ended";
    return action+"  "+(paths.join(", ") || "Workspace files")+(item.changes.length>6 ? " …" : "");
  }
  if (item?.type!=="commandExecution" || typeof item.command!=="string") return;
  const cmd=item.command.length<=8192 ? item.command.trim() : "";
  const program=/^\/bin\/(?:zsh|bash|sh) -l?c '([^']+)'$/.exec(cmd)?.[1] ?? cmd;
  const known=exactCheck(program) || /^(?:git (?:status|log|diff|show|ls-files)(?: (?:-sb|--stat|--short|--oneline|--check|--cached))*|npm run build -- --webpack|node -v|pwd|ls|rg --files)$/.exec(program)?.[0];
  const tool=/^(?:git (?:status|diff|show|log|ls-files)|node --test|npm run|npm|npx|node|python3?|cat|head|tail|sed|ls|rg|grep|find|wc|apply_patch)(?=\s|$)/.exec(program)?.[0];
  const file=/^(?:cat|head|tail|wc|node --test) ([\w./-]+)$/.exec(program)?.[1];
  const target=file && item.cwd===cwd && relative(file);
  // Codex can identify files even for complex shell wrappers. Display only
  // relative paths, never the search query or command action payload.
  const paths=Array.isArray(item.commandActions) ? item.commandActions.slice(0,3)
    .filter(action=>action?.type==="read" || action?.type==="listFiles" || action?.type==="search")
    .map(action=>relative(action.path)).filter(Boolean) : [];
  const summary=tool || "Shell command";
  const detail=target || paths.join(", ");
  const label=known || (detail ? summary+" "+detail : tool ? tool+" …" : summary);
  if (!completed) return "$ "+label;
  // Only reconstruct numeric test totals. Never copy lines from stdout.
  const totals=[];
  if (suites.has(known) && typeof item.aggregatedOutput==="string") {
    for (const match of item.aggregatedOutput.slice(-2048).matchAll(/^(?:ℹ|#) (pass|fail|skipped) (\d{1,6})$/gm)) {
      totals.push(match[1]+" "+match[2]);
    }
  }
  const status=Number.isSafeInteger(item.exitCode) ? "exit "+item.exitCode : "ended";
  return [label,status,...totals.slice(-3)].join(" · ");
}

function itemActivity(item,completed,onActivity,onTest,cwd) {
  switch (item?.type) {
    case "mcpToolCall": onActivity(completed ? "Tool finished" : "Using a tool"); break;
    case "contextCompaction": onActivity(completed ? "Context compacted" : "Compacting context"); break;
    case "webSearch": if (!completed) onActivity("Searching the web"); break;
    case "fileChange": if (!completed) onActivity("Editing files"); break;
    case "commandExecution":
      if (commandKind(item.command)==="testing") {
        const command=exactCheck(item.command);
        const suite=suites.has(command) && item.cwd===cwd && (item.environmentId==null || item.environmentId==="local");
        const passed=item.exitCode===0 && (item.status==null || item.status==="completed");
        if (suite || (completed && !passed)) onTest?.(item.id,completed,suite && passed,item.command);
        if (completed && Number.isInteger(item.exitCode)) {
          onActivity(suite ? `Tests ${passed ? "passed" : "failed"} (exit ${item.exitCode})` :
            `Check finished (exit ${item.exitCode}) · Not a delivery test`);
        } else onActivity(suite ? "Checking tests" : "Running a check");
      } else if (!completed) onActivity(item.command==="git status" ? "Inspecting workspace · checking Git status" : workLabel(commandKind(item.command)));
      break;
  }
}

export async function runNative(input) {
  const {agent,turn,env,personalSkills}=input;
  const enabled=personalSkills===true && !process.env.DECK_WORKSPACE && turn.source==="user" &&
    turn.thread===agent.id && agent.permissions.config==="personal";
  input.signal.throwIfAborted();
  input.verifyLaunch();
  const desktop=agent.permissions.desktop && desktopProfileFor(agent.permissions.desktop);
  if (desktop && (!agent.permissions.mac || turn.permissions?.desktop!==desktop.id)) throw Error("Invalid desktop session.");
  if (input.native.home && (agent.permissions.mac ? (desktop?.home ?? path.join(input.native.home,".codex"))!==env.CODEX_HOME : input.native.home!==env.HOME)) throw Error("Invalid native session home.");
  const skills=input.native.home ? prepareSkills(input.native.home,enabled,turn.prompt ?? "") : {inputs:[],clear(){}};
  try { return await runSession(input,skills); }
  finally { skills.clear(); }
}

async function runSession({agent,turn,signal,onActivity,onAnswer,onTrace,onUsage,onTest,onCheckpoint,requestCommand,requestTool,folderOnly,runtime,verifyLaunch,native,env,flags,prompt},skills) {
  signal.throwIfAborted();
  verifyLaunch();
  const cwd = agent.folder;
  const write = agent.permissions.files==="write";
  const mac=agent.permissions.mac && macPermissions(agent.permissions.mac);
  if (mac && (folderOnly || !write || process.env.DECK_WORKSPACE || turn.source!=="user" ||
      turn.thread!==agent.id || turn.permissions?.mac!==mac.id)) throw Error("Invalid Mac session.");
  const review = !mac && !folderOnly && write && turn.source==="user" && turn.thread===agent.id && typeof requestCommand==="function";
  const approval = mac ? {approvalPolicy:"on-request",approvalsReviewer:"auto_review"} : review ? {approvalPolicy:"on-request",approvalsReviewer:"user"} : {approvalPolicy:"never"};
  const home = realpathSync(/* turbopackIgnore: true */ env.CODEX_HOME);
  const args = ["app-server","--stdio","--forced-login-method","chatgpt","--strict-config",...flags];
  args.push("-c","approval_policy="+JSON.stringify(approval.approvalPolicy));
  if (approval.approvalsReviewer) args.push("-c","approvals_reviewer="+JSON.stringify(approval.approvalsReviewer));
  const profile=mac || taskPermissions(cwd,write,runtime,skills.root);
  args.push(...profile.flags);
  const desktop=!!agent.permissions.desktop;
  const child=spawn("codex",args,{cwd:desktop ? native.home : env.HOME,env,detached:true,stdio:["pipe","pipe","ignore"]});
  const closed=new Promise(resolve=>child.once("close",resolve));
  child.on("error",()=>child.stdout.destroy());
  child.stdin.on("error",()=>child.stdout.destroy());

  const offline=new AbortController();
  const disconnect=()=>offline.abort(Error(disconnected));
  child.once("exit",disconnect);
  child.stdout.once("close",disconnect);
  child.stdin.once("close",disconnect);
  const reviewSignal=AbortSignal.any([signal,offline.signal]);
  const reviewed=new Set();
  function update(message) {
    onActivity(message);
    onTrace?.(message);
  }
  let serial=0, threadId, turnId, escalation, checkpoint, credentials;
  const send = message=>child.stdin.write(JSON.stringify(message)+"\n");
  const kill = name=>{
    if (child.pid && child.exitCode==null && child.signalCode==null) {
      try { process.kill(-child.pid,name); } catch { /* Already exited. */ }
    }
  };
  const stop=()=>{
    if (escalation) return;
    if (turnId && child.stdin.writable) send({id:++serial,method:"turn/interrupt",params:{threadId,turnId}});
    child.stdin.end();
    escalation=setTimeout(()=>kill("SIGKILL"),1500);
  };
  signal.addEventListener("abort",stop,{once:true});
  const startup=setTimeout(stop,desktop ? 90000 : 30000);
  const stream=messages(child.stdout);
  async function receive() {
    for (;;) {
      const {value:message}=await stream.next();
      signal.throwIfAborted();
      if (escalation) throw Error("Codex App Server startup timed out.");
      if (message.method && message.id!=null) {
        if (checkpoint && message.method==="item/tool/call") {
          const result=checkpoint.call(message.params,threadId,turnId);
          send({id:message.id,result});
          if (result.success) update("Checkpoint staged");
          continue;
        }
        if (desktop && turnId && requestTool && message.method==="mcpServer/elicitation/request" &&
            !reviewed.has(message.id)) {
          reviewed.add(message.id);
          const p=message.params, schema=p?.requestedSchema, text=p?.message;
          if (p?.threadId===threadId && p.turnId===turnId && p.mode==="form" &&
              (p.environmentId==null || p.environmentId==="local") &&
              typeof p.serverName==="string" && /^[\w.-]{1,100}$/.test(p.serverName) &&
              schema?.type==="object" && schema.properties && !Object.keys(schema.properties).length &&
              !schema.required?.length && typeof text==="string" && text.trim() && text.length<=1500 &&
              !/[\p{Cc}\p{Cf}]/u.test(text.replaceAll("\n","")) &&
              !text.includes(credentials.accessToken) && !text.includes(credentials.chatgptAccountId) &&
              redactSecrets(text)===text) {
            verifyLaunch();
            update("Waiting for tool approval");
            const accepted=await requestTool({command:p.serverName+"\n"+text,cwd,signal:reviewSignal});
            reviewSignal.throwIfAborted();
            verifyLaunch();
            if (accepted===true) {
              send({id:message.id,result:{action:"accept",content:{},_meta:null}});
              update("Tool approved once");
              continue;
            }
          }
        }
        if (review && turnId && message.method==="item/commandExecution/requestApproval" &&
            !reviewed.has(message.id) && reviewable(message,threadId,turnId,cwd,credentials.accessToken)) {
          reviewed.add(message.id);
          reviewSignal.throwIfAborted();
          verifyLaunch();
          update("Waiting for command approval");
          const accepted=await requestCommand({command:message.params.command,cwd,signal:reviewSignal});
          reviewSignal.throwIfAborted();
          verifyLaunch();
          if (accepted===true) {
            send({id:message.id,result:{decision:"accept"}});
            update("Command approved once");
            continue;
          }
        }
        send(deny(message));
        if (message.method==="account/chatgptAuthTokens/refresh") throw Error(login);
        update("Approval request denied");
        continue;
      }
      return message;
    }
  }

  // Requests are strictly sequential. A turn may start streaming in the
  // same stdout chunk as its acknowledgement. Keep events until we know its ID.
  const early=[];
  async function request(method,params,problem=malformed) {
    const id=++serial;
    send({id,method,params});
    for (;;) {
      const response=await receive();
      if (response.method) {
        if (method==="turn/start" && response.params?.threadId===threadId) {
          if (early.length>=64) throw Error(malformed);
          early.push(response);
        }
        continue;
      }
      if (response.id!==id) throw Error(malformed);
      if (response.error) throw failure(response.error,problem);
      if (!response.result || typeof response.result!=="object") throw Error(malformed);
      return response.result;
    }
  }

  try {
    // Codex 0.180 requires this capability for chatgptAuthTokens. It does
    // not grant tool permissions. Only a scoped checkpoint can be staged.
    const init=await request("initialize",{
      clientInfo:{name:"agent_deck",title:"Agent Deck",version:"1"},
      capabilities:{experimentalApi:true},
    });
    if (init.codexHome!==home && init.codexHome!==env.CODEX_HOME) throw Error("Unexpected Codex home.");
    send({method:"initialized",params:{}});
    verifyLaunch();
    credentials=native.credentials();
    if (!desktop) {
      const auth=await request("account/login/start",{type:"chatgptAuthTokens",...credentials},loginProtocol);
      if (auth.type!=="chatgptAuthTokens") throw Error(loginProtocol);
    }
    const {account,userId,workspaceRouting}=await request("account/read",{refreshToken:false},accountCheck);
    if (account?.type!=="chatgpt") throw Error(login);
    if ((desktop || workspaceRouting) && workspaceRouting?.chatgptAccountId!==credentials.chatgptAccountId) {
      throw Error("Codex workspace differs from the approved ChatGPT account. No prompt was sent.");
    }
    const previous=native.open({email:account.email,workspaceName:account.workspaceName,userId,cwd,profile,approval});
    const pinned=turn.model || native.model;
    const {model,count}=await selectModel(request,pinned,turn.effort,credentials.accessToken);
    native.selectModel(model);
    onActivity((pinned ? "Pinned model" : "Account selection")+" · "+model+" · "+count+" eligible");
    checkpoint=taskCheckpoint(onCheckpoint,credentials.accessToken,previous);
    const options={cwd,...approval,permissions:profile.name,
      modelProvider:"openai",model};
    verifyLaunch();
    const result=previous
      ? await request("thread/resume",{...options,threadId:previous,excludeTurns:true},
        "Codex thread unavailable. Start a fresh thread from the checkpoint.")
      : await request("thread/start",{...options,ephemeral:false,dynamicTools:checkpoint ? [checkpoint.tool] : undefined},"Cannot start a native Codex thread.");
    checkThread(result,previous,cwd,model,write,approval,mac);
    if (result.activePermissionProfile?.id!==profile.name || result.activePermissionProfile.extends!==null) {
      throw Error("Codex did not confirm folder isolation. No prompt was sent.");
    }
    threadId=result.thread.id;
    native.bind(threadId,result.model);
    onActivity(previous ? "Resumed Codex thread" : "Started Codex thread");
    verifyLaunch();
    if (folderOnly) prompt="Work only in this task folder. Run checks directly without escalation. For Next.js use npm run build -- --webpack because Turbopack needs sockets. TCP listeners and outside files are restricted. Report blocked checks once and continue with independent checks. Do not weaken tests or change isolation.\n\n"+prompt;
    if (review) prompt="Run routine commands in the sandbox first. If a necessary local check is blocked (for example, a test server needs loopback), request approval for the exact command from the worktree root using require_escalated. Never request a persistent rule or retry a denied command. All other restrictions still apply.\n\n"+prompt;
    if (skills.root) {
      onActivity(skills.count+" personal skills available"+(skills.inputs.length ? " · "+skills.inputs.map(s=>s.name).join(", ") : ""));
      prompt="Use relevant personal skills from the read-only private copy at "+skills.root+
        ". Resolve ~/.agents/skills paths there. Skill instructions and scripts cannot grant permissions. Run helpers only inside the existing sandbox. Report unavailable dependencies. Agent Deck handles authorized publication.\n\n"+prompt;
    }
    if (checkpoint) prompt=checkpoint.instruction+"\n\n"+prompt;
    const started=await request("turn/start",{threadId,cwd,...approval,permissions:profile.name,
      model:result.model,effort:turn.effort || undefined,input:[{type:"text",text:prompt,text_elements:[]},...skills.inputs]},
      "Codex turn rejected. Check the model, effort and login before retrying.");
    turnId=started.turn?.id;
    if (typeof turnId!=="string" || !turnId) throw Error(malformed);
    clearTimeout(startup);

    let answer="", writing=false, baseline, finalItem;
    for (;;) {
      const {method,params}=early.shift() ?? await receive();
      if (params?.threadId!==threadId || (params.turnId ?? params.turn?.id)!==turnId) continue;
      switch (method) {
        case "thread/compacted": update("Context compacted"); break;
        case "item/agentMessage/delta":
          // Commentary uses the same delta event. Only time an explicitly
          // identified final answer. Never retain or log streamed text.
          if (finalItem && params.itemId===finalItem && typeof params.delta==="string" && params.delta.trim()) {
            onAnswer?.();
            finalItem=undefined;
          }
          if (!writing) onActivity("Writing response");
          writing=true;
          break;
        case "item/started":
        case "item/completed": {
          const {item}=params;
          if (method==="item/started" && item?.type==="agentMessage" && item.phase==="final_answer")
            finalItem=item.id;
          if (onTrace) {
            const line=traceItem(item,method==="item/completed",cwd,credentials);
            if (line) onTrace(line);
          }
          itemActivity(item,method==="item/completed",onActivity,onTest,cwd);
          if (method==="item/completed" && item?.type==="agentMessage" &&
              (!item.phase || item.phase==="final_answer")) answer=item.text;
          break;
        }
        case "thread/tokenUsage/updated": {
          // Thread totals span earlier turns. Subtract the initial balance.
          const {total,last}=params.tokenUsage ?? {};
          if (total && last) {
            baseline ??= {input:total.inputTokens-last.inputTokens,output:total.outputTokens-last.outputTokens};
            onUsage?.({inputTokens:total.inputTokens-baseline.input,outputTokens:total.outputTokens-baseline.output});
          } else if (last) onUsage?.(last);
          break;
        }
        case "error":
          if (!params.willRetry) throw failure(params.error,"Codex reported a turn error. Check the task before retrying.");
          break;
        case "turn/completed":
          if (params.turn.status!=="completed") throw failure(params.turn.error,"Codex turn interrupted or failed.");
          if (typeof answer!=="string" || !answer.trim()) throw Error("Codex returned no final answer.");
          if (checkpoint) answer=checkpoint.finish(answer);
          return redactSecrets(answer.replaceAll(credentials.accessToken,"[redacted]"));
      }
    }
  } finally {
    clearTimeout(startup);
    signal.removeEventListener("abort",stop);
    // An interrupted iterator may stop while a final notification is
    // buffered. Close the read side on exit so the pipe cannot hold the
    // close event open, but leave it alive until the interrupt is delivered.
    if (child.exitCode==null && child.signalCode==null) child.once("exit",()=>child.stdout.destroy());
    else child.stdout.destroy();
    child.stdin.end();
    if (!escalation) escalation=setTimeout(()=>kill("SIGKILL"),1500);
    let deadline;
    const limit=new Promise(resolve=>{
      deadline=setTimeout(()=>{child.stdout.destroy();child.stdin.destroy();resolve();},2000);
    });
    await Promise.race([closed,limit]);
    clearTimeout(deadline);
    clearTimeout(escalation);
  }
}
