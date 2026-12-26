import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";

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

function commandKind(command) {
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

function toolKind(name, input) {
  const tool = typeof name === "string" ? name.toLowerCase().split(/__|\./).at(-1) : "";
  if (/^(bash|exec_command|shell|shell_command)$/.test(tool)) return commandKind(input?.command ?? input?.cmd);
  if (/^(search|glob|grep|web_search)/.test(tool)) return "search";
  if (/^(read|list|web|fetch|open)/.test(tool)) return "reading";
  if (/^(edit|multiedit|write_file|write$|apply_patch|notebookedit|create_file)/.test(tool)) return "editing";
  return /^(run_?)?tests?\b/.test(tool) ? "testing" : "terminal";
}

// One decoder per process. Never forward tool payloads to mission state.
export function agentStream(agent, {onActivity, onLimit, onResult, onUsage, onFailure}) {
  let pending = "";
  const seen = new Set();
  function emit(id, kind) {
    if (!onActivity || !kind) return;
    if (typeof id === "string" && id.length <= 256) {
      if (seen.has(id)) return;
      seen.add(id);
      if (seen.size > 1024) seen.delete(seen.values().next().value);
    }
    onActivity(kind === "search" ? "reading" : kind, kind === "search" ? "search" : operations[kind]);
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
        switch (item?.type) {
          case "command_execution": emit(item.id, commandKind(item.command)); break;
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

export class ProviderLimitError extends Error {
  constructor(retryAfterMs) {
    super("Provider quota or rate limit reached. Check usage before retrying.");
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

// Keep the CLI's own login and connectivity, without forwarding API keys,
// worker credentials, or environment overrides for third-party providers.
function residentEnvironment(agent) {
  const keys = [
    "HOME", "USER", "LOGNAME", "PATH", "SHELL", "TMPDIR", "TMP", "TEMP", "LANG", "LC_ALL", "LC_CTYPE", "TZ",
    "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy",
    "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR",
    ...(agent === "codex" ? ["CODEX_HOME"] : ["CLAUDE_CONFIG_DIR", "CLAUDE_CODE_OAUTH_TOKEN"]),
  ];
  return Object.fromEntries(keys.filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
}

// Share a single local probe across simultaneous launches. No prompt or
// provider call is needed, and a transient probe failure allows a later retry.
let effortProbe;
function checkCodexEffort(env) {
  if (effortProbe && effortProbe.path === env.PATH) return effortProbe.promise;
  const promise = new Promise((resolve, reject) => {
    const probe = execFile("codex", ["exec", "--help"], {env, timeout:5000, killSignal:"SIGKILL"}, (error, stdout) => {
      if (error) reject(new Error("Cannot check Codex reasoning support. Check codex exec --help on the worker."));
      else if (!/^\s*--effort(?:\s|=|$)/m.test(stdout)) reject(new Error("Codex lacks --effort. Choose default reasoning or update the worker CLI."));
      else resolve();
    });
    probe.stdin?.end();
  });
  effortProbe = {path:env.PATH, promise};
  promise.catch(() => { if (effortProbe?.promise === promise) effortProbe = undefined; });
  return promise;
}

const residentCodex = [
  "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "--no-read-memories",
  "--no-subagents", "--disable", "multi_agent_v2", "--web-search", "disabled",
  "--disable", "apps", "--disable", "plugins", "--disable", "hooks",
  "--disable", "browser_use", "--disable", "computer_use", "--disable", "image_generation",
];

export async function runAgent({agent, model="", effort="", resident=false, review, input, cwd, last, stopped, onUsage, onLimit, onActivity}) {
  if (resident && !review) throw new Error("Persistent agents require read-only access.");
  if (stopped()) throw new Error("Stopped");
  const env = resident ? residentEnvironment(agent) : {...process.env};
  delete env.DECK_MODEL_KEY;
  if (effort !== "") {
    if (!resident || agent !== "codex" || !["low","medium","high"].includes(effort)) {
      throw new Error("Invalid reasoning effort. Choose low, medium or high for a Codex agent.");
    }
    await checkCodexEffort(env);
    if (stopped()) throw new Error("Stopped");
  }
  rmSync(last,{force:true});
  const select=model?["--model",model]:[];
  const args = agent === "codex"
    ? ["exec", ...(resident ? residentCodex : []), ...select, ...(effort ? ["--effort",effort] : []),
       ...(onUsage || onActivity ? ["--json"] : []), "--color", "never", "--sandbox", review ? "read-only" : "workspace-write",
       "--output-last-message", last, "-"]
    : ["--print", ...(resident ? ["--restricted", "--safe-mode", "--no-session-persistence", "--setting-sources", "", "--max-turns", "12"] : []), ...select, "--output-format", ...(onLimit || onActivity?["stream-json","--verbose"]:["json"]), "--strict-mcp-config",
       "--permission-mode", review ? "dontAsk" : "acceptEdits",
       "--tools", review ? "Read,Glob,Grep" : "Read,Glob,Grep,Edit,Write,Bash"];
  const child = spawn(agent, args, {cwd, env, detached: true, stdio: "pipe"});
  let output = "", errors = "", timedOut = false;
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  let streamed, failure, diagnostic, rejected;
  const decode = (agent === "claude" ? onLimit : onUsage) || onActivity
    ? agentStream(agent, {
      onActivity, onUsage, onResult:event=>{streamed=event;},
      onFailure(event) {
        if (event.type === "turn.failed") failure = event.error;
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
  let escalation;
  function signal(name) {
    if (!child.pid) return;
    try { process.kill(-child.pid, name); } catch (e) { if (e.code !== "ESRCH") throw e; }
  }
  function stop() {
    if (escalation) return;
    signal("SIGTERM");
    escalation = setTimeout(() => signal("SIGKILL"), 4000);
  }
  const cancel = setInterval(() => { if (stopped()) stop(); }, 400);
  const timeout = setTimeout(() => { timedOut = true; stop(); }, 30 * 60_000);
  try {
    const code = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    decode?.("\n");
    if (resident && streamed?.usage) onUsage?.(streamed.usage, streamed.total_cost_usd);
    if (timedOut) throw new Error("The agent reached its 30-minute limit.");
    if (stopped()) throw new Error("Stopped");
    if (resident && (code !== 0 || failure || streamed?.is_error || (rejected && !streamed?.result))) {
      const diagnostics = [failure?.code, failure?.message, failure, diagnostic, streamed?.is_error && streamed.result, errors];
      if (rejected || diagnostics.some(quotaFailure)) {
        throw new ProviderLimitError(rejected?.resetsAt * 1000 - Date.now());
      }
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
    if (agent === "codex" && existsSync(last)) reply = readFileSync(last, "utf8");
    if (!reply?.trim()) throw new Error(agent + " returned no report.");
    return reply.trim().slice(0, 100000);
  } finally {
    clearTimeout(timeout);
    clearInterval(cancel);
    clearTimeout(escalation);
  }
}
