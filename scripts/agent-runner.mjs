import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { existsSync, lstatSync, readFileSync, rmSync } from "node:fs";

// Only unwrap a single quoted shell program. Inside it, quoted arguments
// are opaque: separators and redirects in data aren't shell operators.
function shellParts(command) {
  if (typeof command !== "string" || command.length > 8192) return [];
  let shell = command.trim();
  const wrapper = /^(?:[\w./-]+\/)?(?:bash|zsh|sh)\s+-(?:l?c|cl)\s+/.exec(shell);
  if (wrapper) {
    const arg = shell.slice(wrapper[0].length);
    if (/^'[^']*'$/.test(arg)) shell = arg.slice(1,-1);
    else if (/^"(?:[^"\\$`]|\\.)*"$/.test(arg)) shell = arg.slice(1,-1).replace(/\\(["\\$`])/g,"$1");
    else return [];
  }
  shell = shell.trim();
  if (/^(?:[\w./-]+\/)?apply_patch(?:\s|$)/.test(shell)) return ["apply_patch"];
  if (shell.includes("$(") || shell.includes("`")) return [];
  const masked = shell.replace(/'[^']*'|"(?:[^"\\]|\\[\s\S])*"|\\[\s\S]/g, token =>
    /^['"]\/dev\/null['"]$/.test(token) ? "/dev/null" : "_");
  if (/['"\\`()]|\$\{|<<|(?:^|\s)#/.test(masked)) return [];
  return masked.toLowerCase().split(/&&|\|\||[;|\n]/)
    .map(s => s.trim().replace(/^(?:\w+=\S+\s+)*(?:[\w./-]+\/)?/, ""));
}

export function commandKind(command) {
  const parts = shellParts(command);
  if (!parts.length) return "terminal";
  if (parts.some(s => /^(?:(?:npm|pnpm|yarn|bun|cargo|go|swift|deno)\s+(?:run\s+)?(?:test|check|lint|typecheck)\b|node\s+(?:--test|scripts\/test)|(?:npx\s+|python3? -m )?(?:pytest|unittest|jest|vitest|playwright test|tsc|eslint)\b)/.test(s))) return "testing";
  if (parts.some(s => /^(?:apply_patch|patch|tee|touch|mkdir|mv|cp|rm|sed -i|git apply)\b/.test(s))) return "editing";
  // Only count stdout writes to ordinary files. Ignore descriptor copies,
  // stderr logs and discarded output, even alongside a real read or search.
  if (parts.some(s => /(?:^|\s)1?>{1,2}\s*(?!\/dev\/null(?:[\s&<>;|]|$))[\w./~-]/.test(s))) return "editing";
  const primary = parts.find(s => !/^(?:cd|pwd|set)(?:\s|$)/.test(s)) ?? parts[0];
  if (/^(?:rg|grep|ag|find|fd|git grep)\b/.test(primary)) return "search";
  return /^(?:cat|less|head|tail|ls|pwd|wc|stat|sed|awk|tree|git\s+(?:status|diff|show|log|ls-files))\b/.test(primary) ? "reading" : "terminal";
}

// Fixed labels only. Commands, tool arguments and model reasoning stay private.
export function workLabel(kind, operation) {
  if (operation === "search" || kind === "search") return "Searching for relevant files and text";
  return ({reading:"Reading files and reviewing changes", editing:"Editing workspace files",
    testing:"Running tests or checks", terminal:"Running a workspace command"})[kind] || "Working";
}

function toolKind(name, input) {
  const tool = typeof name === "string" ? name.toLowerCase().split(/__|\./).at(-1) : "";
  if (/^(bash|exec_command|shell|shell_command)$/.test(tool)) return commandKind(input?.command ?? input?.cmd);
  if (/^(search|glob|grep|web_search)/.test(tool)) return "search";
  if (/^(read|list|web|fetch|open)/.test(tool)) return "reading";
  if (/^(edit|multiedit|write_file|write$|apply_patch|notebookedit|create_file)/.test(tool)) return "editing";
  return /^(run_?)?tests?\b/.test(tool) ? "testing" : "terminal";
}

function commandDetail(command) {
  for (const part of shellParts(command)) {
    if (/^git status\b/.test(part)) return "Checking workspace status";
    if (/^git diff\b/.test(part)) return "Reviewing the diff";
    if (/^git (log|show)\b/.test(part)) return "Reading commit history";
    if (/^(npm|pnpm|bun|yarn) (ci|install|i)\b/.test(part)) return "Installing dependencies";
    if (/^(chromium|google-chrome|chrome)\b/.test(part)) return "Running a browser check";
    if (/^(node|python3?|ruby)\b/.test(part)) return "Running a project script";
  }
}

function checkName(command) {
  const parts=shellParts(command).filter(Boolean);
  // A pipeline or compound command reports only the shell’s final exit status.
  if (parts.length!==1) return;
  for (const part of parts) {
    const cmd=part.replace(/^(?:timeout\s+(?:-[\w=]+\s+)*[\d.]+[smh]?\s+)?(?:env\s+)?(?:\w+=\S+\s+)*/,"");
    const script=/^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(test:shared|test:browser|test:agents|test|check|build|lint|typecheck)(?=\s|$)/.exec(cmd)?.[1];
    if (script) return ({"test:shared":"Shared browser tests","test:browser":"Browser tests","test:agents":"Agent tests",test:"Test suite",check:"Project checks",build:"Build",lint:"Lint",typecheck:"TypeScript"})[script];
    if (/^(?:npx\s+)?(?:tsc|typescript)\b/.test(cmd)) return "TypeScript";
    if (/^(?:npx\s+)?eslint\b/.test(cmd)) return "Lint";
    if (/^(?:npx\s+)?next\s+build\b/.test(cmd)) return "Build";
    if (/^(?:npx\s+)?playwright\s+test\b/.test(cmd)) return "Browser tests";
    if (/^(?:node\s+--test|(?:npx\s+)?(?:jest|vitest|pytest))\b/.test(cmd)) return "Tests";
    if (/^git\s+diff\s+--check\b/.test(cmd)) return "Whitespace check";
  }
}

export function agentStream(agent, {onProgress, onActivity, onLimit, onResult, onUsage, onFailure, onCheck}) {
  let pending = "";
  const seen = new Set();
  function emit(id, kind, label) {
    if (!onActivity || !kind) return;
    if (typeof id === "string" && id.length <= 256) {
      if (seen.has(id)) return;
      seen.add(id);
      if (seen.size > 1024) seen.delete(seen.values().next().value);
    }
    const args=[kind === "search" ? "reading" : kind, kind === "search" ? "search" : operations[kind]];
    if (label) args.push(label);
    onActivity(...args);
  }
  return (chunk) => {
    const lines = (pending + chunk).split("\n");
    pending = lines.pop().slice(-2_000_000);
    for (const line of lines) {
      let event;
      try { event = JSON.parse(line); } catch { continue; }
      if (agent === "claude") {
        if (event?.type === "rate_limit_event") onLimit?.(event.rate_limit_info);
        if (event?.type === "result") onResult?.(event);
        const blocks = event?.message?.content;
        if (onActivity && event?.type === "assistant" && Array.isArray(blocks)) {
          for (const block of blocks) if (block?.type === "tool_use") emit(block.id, toolKind(block.name, block.input));
        }
      } else {
        if (event?.type === "error" || event?.type === "turn.failed") onFailure?.(event);
        if (event?.type === "turn.completed" && event.usage) onUsage?.(event.usage);
        if (!onActivity || !["item.started","item.completed"].includes(event?.type)) continue;
        const item = event.item;
        if (onProgress && item?.type==="agent_message" && item.phase==="commentary" && event.type==="item.completed")
          onProgress({note:item.text});
        switch (item?.type) {
          case "command_execution": {
            const label=onProgress && checkName(item.command);
            if (label) {
              const done=event.type==="item.completed";
              const state=!done ? "running" : item.exit_code===0 ? "passed" : Number.isInteger(item.exit_code) ? "failed" : "ended";
              const counts={};
              if (done && typeof item.aggregated_output==="string") {
                for (const match of item.aggregated_output.slice(-32000).matchAll(/^(?:ℹ|#) (pass|fail|skipped) (\d{1,6})\s*$/gm))
                  counts[match[1]]=(counts[match[1]] || 0)+Number(match[2]);
              }
              onProgress({label,state,...counts});
              onActivity("testing","test",label+" "+(state==="running" ? "started" : state));
              break;
            }
            const kind = commandKind(item.command);
            const detail=onProgress && commandDetail(item.command);
            emit(item.id, kind, detail);
            if (!onProgress && kind === "testing" && event.type === "item.completed" && Number.isInteger(item.exit_code)) {
              onCheck?.(item.exit_code);
            }
            break;
          }
          case "file_change": emit(item.id, "editing"); break;
          case "web_search": emit(item.id, "search"); break;
          case "mcp_tool_call": emit(item.id, toolKind(item.tool, item.arguments)); break;
        }
      }
    }
  };
}

const operations = {reading:"read", editing:"edit", testing:"test", terminal:"shell"};

// One cooldown for movement and trace writes. The normal worker checkpoint
// persists the final in-memory burst even when the process exits early.
export function jobActivity(job, save, history) {
  let timer, latest, dirty = false, closed = false;
  function flush() {
    timer = undefined;
    if (closed || (job && job.state !== "working")) return;
    const moved = job && latest !== job.activity?.kind;
    if (!dirty && !moved) return;
    if (moved) job.activity = {kind:latest, marker:Date.now()};
    dirty = false;
    save();
    timer = setTimeout(flush, 2500);
  }
  return {
    update(kind, detail) {
      if (closed || (job && job.state !== "working") || typeof kind !== "string" || !Object.hasOwn(operations,kind)) return;
      if (history) {
        const operation = kind === "reading" && detail === "search" ? "search" : operations[kind];
        const time = Date.now();
        const last = history.at(-1);
        if (last?.operation === operation && time-last.time < 10000) {
          last.count++;
          last.time = time;
        } else {
          history.push({operation,time,count:1});
          if (history.length > 24) history.shift();
        }
        dirty = true;
      }
      latest = kind;
      if (!timer) flush();
    },
    close() {
      closed = true;
      clearTimeout(timer);
      if (job) delete job.activity;
    },
  };
}

const limitMessage = "Provider quota or rate limit reached. Check usage before retrying.";
export class ProviderLimitError extends Error {
  constructor(retryAfterMs) {
    super(limitMessage);
    this.code = "PROVIDER_LIMIT";
    if (Number.isSafeInteger(retryAfterMs) && retryAfterMs > 0) this.retryAfterMs = retryAfterMs;
  }
}

// Only inspect failure diagnostics. Prompts, tool events and successful answers
// may themselves discuss rate limits.
function quotaFailure(text) {
  if (typeof text !== "string") return false;
  return /\b(?:insufficient_quota|quota (?:exceeded|exhausted)|exceeded your (?:current )?quota|429 Too Many Requests)\b/i.test(text)
    || /\b(?:usage|rate)[ _-]limit[ _-](?:reached|exceeded|error)\b/i.test(text)
    || /\b(?:hit|reached|exceeded) (?:your |the )?(?:claude |codex )?(?:usage|rate|session) limit\b/i.test(text)
    || /\byou['’]ve hit your (?:claude |codex )?limit\b/i.test(text);
}

// Only fixed messages may leave the CLI boundary. Both stderr and JSON
// diagnostics can contain private paths, prompt text or credentials.
const codexFailures = {
  context:"The request exceeds the Codex context window. Shorten the message or start a new task with a checkpoint.",
  login:"Login required. Check the worker Codex account.",
  model:"Codex rejected the model or reasoning effort. Check support for the selected account.",
  configuration:"Codex rejected CLI options or configuration. Check the worker CLI version and settings.",
  sandbox:"Codex could not start its sandbox. Check worker sandbox support.",
  connection:"Codex reported a connection failure. Check worker connectivity.",
  unknown:"Codex failed. Check CLI login, model, flags and sandbox support on the worker.",
};

function codexFailure(diagnostics) {
  const matches = pattern => diagnostics.some(value=>typeof value==="string" && pattern.test(value));
  if (matches(/\b(?:context_length_exceeded|context_window_exceeded|context window (?:exceeded|exhausted)|exceeds? (?:the |your |this model.s )?(?:maximum )?context (?:length|window))\b/i)) return codexFailures.context;
  if (matches(/\b(?:login required|not logged in|401 unauthorized|token_expired)\b/i)) return codexFailures.login;
  if (matches(/\b(?:model_not_found|unsupported_model|unsupported reasoning effort|model .{0,100}is not supported)\b/i)) return codexFailures.model;
  if (matches(/\b(?:unexpected argument|unknown (?:feature|variant|field)|error loading config|invalid configuration)\b/i)) return codexFailures.configuration;
  if (matches(/\b(?:failed to (?:initialize|start|create) (?:the )?sandbox|sandbox initialization failed)\b|sandbox-exec:/i)) return codexFailures.sandbox;
  if (matches(/\b(?:error sending request for url|connection refused|dns error|stream disconnected before completion)\b/i)) return codexFailures.connection;
  return codexFailures.unknown;
}

export function codexFailureCategory(message) {
  if (message===limitMessage) return "limit";
  if (message==="codex returned no report.") return "empty reply";
  if (/^(Cannot check Codex support\.|Codex lacks )/.test(message)) return "capability check";
  if (/^(Project \.codex\/config\.toml|Cannot inspect Codex workspace)/.test(message)) return "workspace check";
  return Object.keys(codexFailures).find(key=>codexFailures[key]===message) ?? "unknown";
}

// Keep the CLI's own login and connectivity, without forwarding API keys,
// worker credentials, or environment overrides for third-party providers.
export function residentEnvironment(agent) {
  const keys = [
    "HOME", "USER", "LOGNAME", "PATH", "SHELL", "TMPDIR", "TMP", "TEMP", "LANG", "LC_ALL", "LC_CTYPE", "TZ",
    "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy",
    "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR",
    ...(agent === "codex" ? ["CODEX_HOME"] : ["CLAUDE_CONFIG_DIR", "CLAUDE_CODE_OAUTH_TOKEN"]),
  ];
  return Object.fromEntries(keys.filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
}

const residentCodex = [
  "--ephemeral", "--strict-config", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules", "--no-read-memories",
  "-c", 'forced_login_method="chatgpt"', "-c", 'approval_policy="never"',
  "-c", "sandbox_workspace_write.network_access=false",
  "-c", "sandbox_workspace_write.exclude_tmpdir_env_var=true", "-c", "sandbox_workspace_write.exclude_slash_tmp=true",
  "--disable", "skill_mcp_dependency_install", "--disable", "shell_snapshot",
  "--no-subagents", "--disable", "multi_agent_v2", "--web-search", "disabled",
  "--disable", "apps", "--disable", "plugins", "--disable", "hooks",
  "--disable", "browser_use", "--disable", "computer_use", "--disable", "image_generation",
];

// Linux repository tasks get a new mount and PID namespace for each run.
// Only the selected checkout, CLI runtime, private reply scratch space and
// the provider login are mounted. GitHub credentials and Git admin files
// belong to the outer service. Missing isolation is a launch failure.
export function sandboxArgs(agent,args,cwd,last,env,review,image,network) {
  const scratch=path.dirname(last);
  const id=path.basename(path.dirname(cwd));
  if (!/^sha256:[a-f0-9]{64}$/.test(image) || !/^(none|deck-[a-z0-9-]+)$/.test(network) ||
      !/^[a-f0-9-]{36}$/.test(id) || [scratch,cwd,env.HOME,env.CODEX_HOME].some(dir=>dir?.includes(",")))
    throw Error("Verify the pinned sandbox image, private network and workspace.");
  const uid=process.getuid(),gid=process.getgid();
  if (!uid) throw Error("Run the repository worker as a dedicated non-root user.");
  const mounts=["run","--name","deck-"+id,"--rm","--pull=never","--init","-i","--network="+network,
    "--read-only","--cap-drop=ALL","--security-opt=no-new-privileges","--pids-limit=256","--memory=2g","--cpus=2",
    "--user",uid+":"+gid,"--tmpfs","/tmp:rw,nosuid,nodev","--tmpfs","/home/deck:rw,uid="+uid+",gid="+gid,
    "--env","HOME=/home/deck","--mount","type=bind,src="+scratch+",dst="+scratch,
    "--mount","type=bind,src="+cwd+",dst="+cwd+(review?",readonly":""),"--workdir",cwd];
  if (agent==="codex") {
    const auth=path.join(env.CODEX_HOME || path.join(env.HOME,".codex"),"auth.json");
    mounts.push("--mount","type=bind,src="+auth+",dst=/home/deck/.codex/auth.json,readonly");
  } else {
    if (!env.CLAUDE_CODE_OAUTH_TOKEN) throw Error("Configure Claude login on this worker.");
    mounts.push("--env","CLAUDE_CODE_OAUTH_TOKEN");
  }
  return [...mounts,"--entrypoint",agent,image,...args];
}

export async function runAgent({agent,isolatedRepository=false, model="", effort="", resident=false, review, prepare, input, cwd, last, stopped, onWriterState, onProgress, onUsage, onLimit, onActivity, onCheck}) {
  if (resident && !review && (agent !== "codex" || !prepare)) throw new Error("Workspace writes require an approved Codex task.");
  if (stopped()) throw new Error("Stopped");
  const env = resident ? residentEnvironment(agent) : {...process.env};
  delete env.DECK_MODEL_KEY;
  const codexFlags = [...residentCodex];
  if (resident && agent === "codex") {
    if (!prepare) throw Error("Missing Codex permissions check.");
    input = await prepare(env, codexFlags);
    if (stopped()) throw Error("Stopped");
  }
  rmSync(last,{force:true});
  const select=model?["--model",model]:[];
  const args = agent === "codex"
    ? ["exec", ...(resident ? codexFlags : []), ...select, ...(effort ? ["--effort",effort] : []),
       ...(onUsage || onActivity ? ["--json"] : []), "--color", "never", ...(resident ? [] : ["--sandbox", review ? "read-only" : "workspace-write"]),
       "--output-last-message", last, "-"]
    : ["--print", ...(resident ? ["--restricted", "--safe-mode", "--no-session-persistence", "--setting-sources", "", "--max-turns", "12"] : []), ...select, "--output-format", ...(onLimit || onActivity?["stream-json","--verbose"]:["json"]), "--strict-mcp-config",
       "--permission-mode", review ? "dontAsk" : "acceptEdits",
       "--tools", review ? "Read,Glob,Grep" : "Read,Glob,Grep,Edit,Write,Bash"];
  if (isolatedRepository && (process.platform!=="linux" || !resident || !existsSync("/usr/bin/docker")))
    throw Error("Repository sandbox unavailable on this worker.");
  const dockerArgs=isolatedRepository && sandboxArgs(agent,args,cwd,last,env,review,process.env.DECK_RUNNER_IMAGE,process.env.DECK_RUNNER_NETWORK);
  onWriterState?.("running");
  const child = isolatedRepository
    ? spawn("/usr/bin/docker",dockerArgs,{cwd:"/",env:{PATH:"/usr/bin:/bin",...(agent==="claude" && {CLAUDE_CODE_OAUTH_TOKEN:env.CLAUDE_CODE_OAUTH_TOKEN})},detached:true,stdio:"pipe"})
    : spawn(agent, args, {cwd, env, detached: true, stdio: "pipe"});
  let output = "", errors = "", timedOut = false;
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  let streamed, failure, diagnostic, rejected;
  const decode = (agent === "claude" ? onLimit : onUsage) || onActivity
    ? agentStream(agent, {
      onProgress, onActivity, onUsage, onCheck, onResult:event=>{streamed=event;},
      onFailure(event) {
        if (event.type === "turn.failed") failure = event.error || {};
        else diagnostic = event.message; // May be transient. Only use it if the CLI ultimately fails.
      },
      onLimit(info) {
        if (info?.status === "rejected") rejected = info;
        onLimit?.(info);
      },
    })
    : undefined;
  child.stdout.on("data", text => {
    if (decode) decode(text);
    else if (agent === "claude") output = (output + text).slice(-2_000_000);
  });
  child.stderr.on("data", text => { errors = (errors + text).slice(-2000); });
  child.stdin.on("error", () => {}); // An early CLI failure can close stdin before the prompt.
  child.stdin.end(input);
  let escalation, containerStopped;
  function signal(name) {
    if (!child.pid) return;
    try { process.kill(-child.pid, name); } catch (e) { if (e.code !== "ESRCH") throw e; }
  }
  function stop() {
    if (escalation) return;
    if (isolatedRepository) {
      const name="deck-"+path.basename(path.dirname(cwd));
      // Closing the CLI does not prove the container has stopped. Await
      // Docker before collecting the final observation, even on cancellation.
      containerStopped=new Promise(resolve=>execFile("/usr/bin/docker",["stop","--time=2",name],
        {env:{PATH:"/usr/bin:/bin"},timeout:8000},error=>resolve(!error)));
    }
    signal("SIGTERM");
    escalation = setTimeout(() => signal("SIGKILL"), 4000);
  }
  const cancel = setInterval(() => { if (stopped()) stop(); }, 400);
  // Only standalone missions have a wall-clock deadline. Resident turns use worker cancellation.
  const timeout = resident ? undefined : setTimeout(() => { timedOut = true; stop(); }, 30 * 60_000);
  try {
    const code = await new Promise((resolve, reject) => {
      child.once("error", error=>{
        if (!child.pid) onWriterState?.("not-started");
        reject(error);
      });
      child.once("close", resolve);
    });
    clearInterval(cancel);
    clearTimeout(timeout);
    clearTimeout(escalation);
    if (onWriterState) {
      let settled=code!==null;
      if (isolatedRepository && containerStopped) settled=await containerStopped;
      if (!isolatedRepository && child.pid) {
        // A surviving process group can still modify a shared folder.
        try { process.kill(-child.pid,0); settled=false; }
        catch (error) { settled=error.code==="ESRCH"; }
      }
      if (settled) onWriterState("stopped");
    }
    decode?.("\n");
    if (resident && streamed?.usage) onUsage?.(streamed.usage, streamed.total_cost_usd);
    if (timedOut) throw new Error("The agent reached its 30-minute limit.");
    if (stopped()) throw new Error("Stopped");
    if (resident && (code !== 0 || failure || streamed?.is_error || (rejected && !streamed?.result))) {
      const diagnostics = [failure?.code, failure?.message, failure, diagnostic, streamed?.is_error && streamed.result, errors];
      if (rejected || diagnostics.some(quotaFailure)) {
        throw new ProviderLimitError(rejected?.resetsAt * 1000 - Date.now());
      }
      if (agent === "codex") throw Error(codexFailure(diagnostics));
    }
    let reply;
    if (agent === "claude") {
      let response;
      try { response = streamed??JSON.parse(output); } catch { /* report invalid output below */ }
      if (response?.is_error) throw new Error(response.result || "Claude reported an error.");
      reply = response?.result;
      if (response?.usage && (!resident || !streamed)) onUsage?.(response.usage,response.total_cost_usd);
    }
    if (code !== 0) throw new Error(errors.trim().slice(-700) || agent + " exited without completing the task.");
    if (agent === "codex" && existsSync(last)) {
      if (isolatedRepository && !lstatSync(last).isFile()) throw Error("Invalid sandbox reply.");
      reply = readFileSync(last, "utf8");
    }
    if (!reply?.trim()) throw new Error(agent + " returned no report.");
    return resident ? reply.trim() : reply.trim().slice(0, 100000);
  } finally {
    clearTimeout(timeout);
    clearInterval(cancel);
    clearTimeout(escalation);
  }
}
