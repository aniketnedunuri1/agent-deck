import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { nodeShellFlags } from "./resident-node.mjs";
import { parse } from "smol-toml";

export const efforts = ["none", "minimal", "low", "medium", "high", "xhigh"];

function home() {
  return process.env.CODEX_HOME || path.join(homedir(), ".codex");
}

// Never propagate a parser diagnostic. It can contain lines from the file.
function localFile(name) {
  const file = path.join(home(), name);
  const stat = lstatSync(/* turbopackIgnore: true */ file, { throwIfNoEntry:false });
  if (!stat) return "";
  if (!stat.isFile() || stat.size > 1024*1024) throw Error("Invalid Codex file.");
  return readFileSync(/* turbopackIgnore: true */ file, "utf8");
}

export function redactSecrets(text) {
  return text.replace(/-----BEGIN [^\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\n]*PRIVATE KEY-----|$)/gi, "[redacted]")
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[a-z0-9_-]+/gi, "[redacted]")
    .replace(/\bBearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/\b[\w-]*(?:password|passwd|token|secret|api[_-]?key|authorization|credential)s?["']?\s*[:=].*/gi, "[redacted]");
}

// Only server/action identifiers and a fingerprint of the reviewed target
// leave the worker. A changed endpoint requires a new selection.
function settings() {
  const servers = new Map();
  let config;
  try {
    config = parse(localFile("config.toml"));
  } catch {
    return { model:"", effort:"", servers, unavailable:true };
  }
  const model = typeof config.model === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/.test(config.model)
    && redactSecrets(config.model) === config.model ? config.model : "";
  const effort = efforts.includes(config.model_reasoning_effort) ? config.model_reasoning_effort : "";
  let reviewed;
  try { reviewed = JSON.parse(process.env.DECK_MCP_READS || "{}"); } catch { reviewed = {}; }
  for (const [name, entry] of Object.entries(config.mcp_servers || {})) {
    if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(name) || redactSecrets(name)!==name ||
        !entry || Object.keys(entry).some(k=>!["enabled","url","enabled_tools"].includes(k)) ||
        (entry.enabled !== undefined && entry.enabled !== true) ||
        JSON.stringify(entry.enabled_tools) !== '["read_status"]' ||
        typeof entry.url !== "string" || entry.url !== reviewed?.[name] ||
        !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/mcp$/.test(entry.url)) continue;
    const digest = createHash("sha256").update(entry.url).digest("hex").slice(0,16);
    servers.set(name+"/read_status@"+digest, entry.url);
  }
  return {model, effort, servers, mac:macProfile(config), desktop:desktopProfile(config)};
}

// Project only the configured sandbox. Never pass the user's config file,
// credentials, hooks or arbitrary config keys to a private App Server.
function macProfile(config) {
  const policy=config.permissions?.personal;
  const net=policy?.network;
  const fs=Object.create(null);
  for (const [raw,mode] of Object.entries(policy?.filesystem ?? {})) {
    const key=raw.startsWith("~/") ? homedir()+raw.slice(1) : raw;
    if (Object.hasOwn(fs,key)) return;
    fs[key]=mode;
  }
  if (config.default_permissions!=="personal" || config.approval_policy!=="on-request" ||
      config.features?.network_proxy!==true || !fs || !net ||
      Object.keys(policy).some(k=>!["filesystem","network"].includes(k)) ||
      fs[":minimal"]!=="read" || fs[":workspace_roots"]!=="write" ||
      Object.entries(fs).some(([key,v])=>!(key.startsWith("/") && key!=="/" && path.normalize(key)===key ||
        [":minimal",":workspace_roots",":tmpdir"].includes(key)) || !["read","write","none"].includes(v)) ||
      Object.keys(net).some(k=>!["enabled","allow_local_binding","domains"].includes(k)) ||
      net.enabled!==true || typeof net.allow_local_binding!=="boolean" || !net.domains ||
      !Object.keys(net.domains).length || Object.values(net.domains).some(v=>v!=="allow" && v!=="deny")) return;
  const inline=value=>"{"+Object.entries(value).map(([key,v])=>JSON.stringify(key)+"="+JSON.stringify(v)).join(",")+"}";
  const flags=["-c",'default_permissions="personal"',"-c","features.network_proxy=true",
    "-c","permissions.personal.filesystem="+inline(fs),
    "-c","permissions.personal.network={enabled=true,allow_local_binding="+net.allow_local_binding+",domains="+inline(net.domains)+"}"];
  const id=createHash("sha256").update(JSON.stringify(flags)).digest("hex");
  const roots=Object.keys(fs).filter(k=>k.startsWith("/") && fs[k]==="write");
  return {name:"personal",flags,id,roots,tmp:fs[":tmpdir"]==="write"};
}

export function macPermissions(id) {
  const profile=settings().mac;
  if (!profile || profile.id!==id) throw Error("Personal Mac permissions changed. Review access before sending.");
  return profile;
}

// A tools-enabled thread uses Codex's own signed-in home. Respect disabled
// features and plugin permissions, but never start unrelated standalone MCPs.
function desktopProfile(config) {
  const names=Object.keys(config.mcp_servers ?? {}).sort();
  if (names.some(name=>!/^[a-zA-Z0-9_-]{1,100}$/.test(name))) return;
  const features=["apps","plugins","browser_use","computer_use"];
  const flags=["-c","notify=[]",...names.flatMap(name=>["-c","mcp_servers."+name+".enabled=false"])];
  const settings=[home(),config.plugins,config.marketplaces,config.apps,config.features,names];
  for (const name of features) {
    if (config.features?.[name]!==false) flags.push("--enable",name);
  }
  return {id:createHash("sha256").update(JSON.stringify(settings)).digest("hex"),home:home(),flags};
}

export function desktopProfileFor(id) {
  const profile=settings().desktop;
  if (!profile || profile.id!==id) throw Error("Desktop tools changed. Review the current settings in a new task.");
  return profile;
}

export function personalDefaults() {
  const {model, effort, servers,mac,desktop} = settings();
  return {model, effort, servers:[...servers.keys()].sort(),...(mac && {mac:mac.id,desktop:desktop?.id})};
}

export const disableMotion = 'mcp_servers.motion={enabled=false,url="https://mcp.motion.dev"}';

// --ignore-user-config leaves project layers eligible. Reject them before
// launch even when a parent directory or a trusted project supplied one.
export function checkCodexWorkspace(cwd, permissions, flags=[]) {
  const dir = realpathSync(/* turbopackIgnore: true */ cwd);
  let account;
  try { account = realpathSync(/* turbopackIgnore: true */ home()); }
  catch { /* No account directory yet. Do not exempt any project path. */ }
  for (let current = dir; ; current = path.dirname(current)) {
    const file = path.join(current, ".codex", "config.toml");
    if (path.dirname(file) !== account) {
      let layer;
      try { layer = lstatSync(/* turbopackIgnore: true */ file, {throwIfNoEntry:false}); }
      catch { throw Error("Cannot inspect Codex workspace configuration. Check worker access to project and ancestor folders."); }
      // Allow Deck’s static registry entry only when the runner disables it.
      // Reject other project settings, including parent layers and symlinks.
      if (layer && flags.includes(disableMotion) && current===dir && layer.isFile() && layer.size<128 &&
          realpathSync(/* turbopackIgnore: true */ file)===file &&
          readFileSync(/* turbopackIgnore: true */ file,"utf8").trim()===
            '[mcp_servers.motion]\ntype = "http"\nurl = "https://mcp.motion.dev"') continue;
      if (layer) throw Error("Project .codex/config.toml layers cannot be safely inherited. Choose a clean workspace.");
    }
    if (current === path.dirname(current)) break;
  }
  let auth;
  try { auth = JSON.parse(localFile("auth.json") || "{}"); }
  catch { throw Error("Check Codex login storage on the worker."); }
  if (auth?.OPENAI_API_KEY || (auth?.auth_mode && auth.auth_mode !== "chatgpt")) {
    throw Error("Persistent Codex requires a ChatGPT CLI login. API-key authentication is disabled.");
  }
  if (permissions?.config === "personal" && settings().unavailable) {
    throw Error("Personal Codex preferences unavailable. Check config.toml or choose Isolated.");
  }
}

// The CLI never receives an MCP connection. A trusted, stateless loopback
// server receives no prompts, model-supplied arguments, secrets or redirects.
async function readStatus(url, signal, authorize) {
  const protocolVersion = "2025-06-18";
  const rpc = async (id, method, params) => {
    const response = await fetch(url, {
      method:"POST", signal, redirect:"error",
      headers:{"Content-Type":"application/json",Accept:"application/json, text/event-stream",
        "MCP-Protocol-Version":protocolVersion},
      body:JSON.stringify({jsonrpc:"2.0",id,method,params}),
    });
    if (!response.ok || response.headers.has("mcp-session-id")) {
      await response.body?.cancel();
      throw Error();
    }
    if (!id) return response.body?.cancel();
    let size = 0;
    const chunks = [];
    for await (const chunk of response.body) {
      if ((size += chunk.length) > 65536) throw Error();
      chunks.push(chunk);
    }
    const data = JSON.parse(Buffer.concat(chunks).toString());
    if (data.jsonrpc !== "2.0" || data.id !== id || data.error || !data.result) throw Error();
    return data.result;
  };
  const init = await rpc(1, "initialize", {protocolVersion, capabilities:{}, clientInfo:{name:"agent-deck",version:"1"}});
  if (init.protocolVersion !== protocolVersion || !init.capabilities?.tools) throw Error();
  await rpc(undefined, "notifications/initialized", {});
  const {tools} = await rpc(2, "tools/list", {});
  const matches = tools.filter(t=>t.name === "read_status");
  const hints = matches[0]?.annotations;
  if (matches.length !== 1 || hints?.readOnlyHint !== true || hints.destructiveHint === true) throw Error();
  authorize();
  const result = await rpc(3, "tools/call", {name:"read_status",arguments:{}});
  const value = result.content?.[0];
  if (result.isError || value?.type !== "text" || typeof value.text !== "string") throw Error();
  return redactSecrets(value.text).slice(0,1000);
}

export async function approvedReads(permissions, signal, verifyLaunch) {
  if (permissions?.mcp !== "inherit") return [];
  const {servers} = settings();
  const selected = permissions.servers;
  if (!selected.length || selected.some(id=>!servers.has(id))) throw Error("MCP read approval changed. Review Tools & Permissions.");
  if (process.env.NODE_USE_ENV_PROXY === "1" || [process.env.NODE_OPTIONS, ...process.execArgv].some(s=>s?.includes("--use-env-proxy"))) {
    throw Error("Disable Node environment proxies to use loopback MCP.");
  }
  const batch = new AbortController();
  try {
    const limit = AbortSignal.any([signal, batch.signal, AbortSignal.timeout(10000)]);
    return await Promise.all(selected.map(async id => ({
      source:id.split("@")[0], text:await readStatus(servers.get(id),limit,()=>{
        limit.throwIfAborted();
        verifyLaunch?.();
        if (settings().servers.get(id)!==servers.get(id)) throw Error();
      }),
    })));
  } catch {
    batch.abort();
    signal.throwIfAborted();
    throw Error("Approved MCP read unavailable. Check local server and read-only tool metadata.");
  }
}

// Legacy --sandbox and sandboxPolicy discard the named profile's read
// restrictions. Use the same policy for exec, native start, resume and turns.
export function taskPermissions(cwd,write,runtime,skills) {
  const name=write ? "deck" : "deck-read";
  const node=runtime?.node ?? process.execPath;
  const bin=path.dirname(node);
  const npm=path.resolve(bin,"../lib/node_modules/npm");
  const roots=['":minimal"="read"','":project_roots"='+JSON.stringify(write ? "write" : "read")];
  for (const file of [bin,npm,"/System/Library/OpenSSL",skills]) {
    if (file) roots.push(JSON.stringify(file)+'="read"');
  }
  // On macOS :minimal also exposes the shared temporary directory.
  if (process.platform==="darwin") roots.push('"/private/tmp"="none"');
  return {name,flags:[
    "-c","default_permissions="+JSON.stringify(name),
    "-c","permissions."+name+".filesystem={"+roots.join(",")+"}",
    "-c","permissions."+name+".network.enabled=false",
    ...nodeShellFlags({node},{PATH:"/usr/bin:/bin"}),
    "-c","shell_environment_policy.set.TMPDIR="+JSON.stringify(cwd),
  ]};
}

// One cached capability check per worker and PATH. Never fall back to
// legacy read-only on CLIs without named permission profiles.
function codexHelp(env,command) {
  return new Promise((resolve,reject)=>{
    const child=execFile("codex",[command,"--help"],{env,timeout:5000,killSignal:"SIGKILL"},(error,help)=>{
      if (error) reject(Error("Cannot check Codex support. Check codex "+command+" --help on the worker."));
      else resolve(help);
    });
    child.stdin?.end();
  });
}
let probe;
export async function checkCodexFlags(env, flags, effort) {
  if (effort && !efforts.includes(effort)) throw Error("Invalid reasoning effort.");
  if (!probe || probe.path !== env.PATH) {
    const promise=Promise.all([codexHelp(env,"exec"),codexHelp(env,"sandbox")]);
    probe = {path:env.PATH,promise};
  }
  const current = probe;
  try {
    const [help,sandbox] = await current.promise;
    const required = [...(effort ? ["--effort"] : []), "--sandbox","--model","--config", ...flags.filter(s=>s.startsWith("--"))];
    for (const flag of required) {
      if (!new RegExp("^\\s*(?:-\\w,\\s*)?"+flag+"(?:\\s|=|$)", "m").test(help)) {
        throw Error("Codex lacks "+flag+". Update the worker CLI.");
      }
    }
    if (!/^\s*(?:-P,\s*)?--permission-profile\s/m.test(sandbox)) {
      throw Error("Codex lacks folder permissions. Update the worker CLI.");
    }
  } catch (error) {
    if (probe === current) probe = undefined;
    throw error;
  }
}

// Local App Server's external ChatGPT login takes only the short-lived
// access token and account ID. Never copy a refresh token or auth file.
export function nativeCredentials() {
  let auth;
  try { auth = JSON.parse(localFile("auth.json")); } catch { /* sanitized below */ }
  const {account_id,access_token} = auth?.tokens ?? {};
  if (auth?.auth_mode!=="chatgpt" || auth.OPENAI_API_KEY ||
      typeof account_id!=="string" || !account_id || typeof access_token!=="string" || !access_token) {
    throw Error("Native sessions require a file-backed Codex ChatGPT login. Check your login or choose the CLI runner.");
  }
  return {chatgptAccountId:account_id,accessToken:access_token};
}
