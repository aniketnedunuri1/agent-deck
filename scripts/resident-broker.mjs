import { timingSafeEqual } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

export function workerToken(file, workspace) {
  if (!file || !path.isAbsolute(file)) throw Error("Use an absolute DECK_WORKER_TOKEN_FILE.");
  const resolved = realpathSync(/* turbopackIgnore: true */ file);
  const folder = realpathSync(/* turbopackIgnore: true */ workspace);
  const info = statSync(/* turbopackIgnore: true */ resolved);
  if (resolved.startsWith(folder + path.sep) || folder === path.parse(folder).root ||
      !info.isFile() || info.size>256 || (info.mode & 0o027)) {
    throw Error("Use a private worker credential file outside the workspace.");
  }
  const token = readFileSync(/* turbopackIgnore: true */ resolved,"utf8").trim();
  if (!/^[\w-]{43,128}$/.test(token)) throw Error("Invalid worker credential.");
  return token;
}

// Dedicated machine endpoint. The web service reads this file on every poll
// so removing or rotating it revokes future access without a server restart.
function authorized(request) {
  const headers = request.headers;
  const file = process.env.DECK_WORKER_TOKEN_FILE;
  if (!process.env.DECK_WORKSPACE || process.env.DECK_MANAGED_WORKER !== "1" ||
      process.env.DECK_OUTBOUND_WORKER !== "1" || !file || !path.isAbsolute(file) ||
      !/^127\.0\.0\.1:\d+$/.test(headers.get("host")) || headers.has("origin") ||
      headers.has("tailscale-user-login")) return false;
  try {
    const token = workerToken(file,process.env.DECK_WORKSPACE);
    const expected = Buffer.from("Bearer " + token);
    const received = Buffer.from(headers.get("authorization") || "");
    return expected.length === received.length && timingSafeEqual(expected,received);
  } catch { return false; }
}

const count = n => Number.isSafeInteger(n) && n >= 0;
const uuid = id => typeof id === "string" && /^[a-f0-9-]{36}$/.test(id);
const bounded = (s,n) => typeof s === "string" && s.length <= n;
function validJob(job) {
  if (!uuid(job?.id) || !bounded(job.activity,1500)) return false;
  const r = job.result;
  if (r === undefined) return true;
  return r && typeof r.answer==="string" && bounded(r.error,2000) &&
    ((r.answer.trim() && !r.error) || (r.error.trim() && !r.answer)) && count(r.durationMs) &&
    [r.inputTokens,r.outputTokens].every(n=>n===null || count(n)) &&
    (r.retryAfterMs === undefined || (r.error && count(r.retryAfterMs)));
}

export async function workerRequest(request, exchange) {
  const reply = (status, data={}) => Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
  if (!authorized(request)) return reply(403);
  const size = Number(request.headers.get("content-length"));
  if (!count(size) || !size || size > 8 * 1024 ** 2 || request.headers.has("transfer-encoding")) return reply(413);
  const body = await request.json().catch(()=>null);
  if (!uuid(body?.owner) || !count(body.sequence) || !body.sequence || !count(body.availableMemory) ||
      (body.pressure !== undefined && !["elevated","critical"].includes(body.pressure)) ||
      !Array.isArray(body.jobs) || body.jobs.length>10 || !body.jobs.every(validJob) ||
      new Set(body.jobs.map(j=>j.id)).size !== body.jobs.length) return reply(400);
  // Check again after a potentially slow upload.
  if (!authorized(request)) return reply(403);
  const result = exchange(body);
  return result ? reply(200,result) : reply(409);
}

// Separate private-proxy channel. A browser login, cloud worker credential,
// or renderer relay alone never authorizes this device endpoint.
export async function macRequest(request,exchange) {
  const {DECK_HOST:host,DECK_LOGIN:login}=process.env;
  const h=request.headers;
  const reply=(status,value={})=>Response.json(value,{status,headers:{"Cache-Control":"no-store"}});
  const token=/^Bearer ([\w-]{43})$/.exec(h.get("authorization"))?.[1];
  if (!token || !login || !host?.endsWith(".ts.net") || h.get("tailscale-user-login")!==login ||
      h.has("origin") || h.has("sec-fetch-site") || h.has("x-agent-deck") ||
      process.env.DECK_HOST_ROUTING!=="1" || process.env.DECK_MANAGED_WORKER!=="1") return reply(403);
  const size=Number(h.get("content-length"));
  if (!count(size) || !size || size>8*1024**2 || h.has("transfer-encoding")) return reply(413);
  const body=await request.json().catch(()=>null);
  if (!uuid(body?.owner) || body.protocol!==2 || !count(body.sequence) || !body.sequence ||
      !count(body.availableMemory) || !Array.isArray(body.jobs) || body.jobs.length>10 ||
      !body.jobs.every(j=>validJob(j) && uuid(j.attempt)) ||
      new Set(body.jobs.map(j=>j.id)).size!==body.jobs.length ||
      Object.keys(body).some(k=>!["protocol","owner","sequence","availableMemory","pressure","jobs","capabilities","operations","operation"].includes(k)))
    return reply(400);
  try {
    const result=exchange(body,token);
    return result ? reply(200,result) : reply(409);
  } catch { return reply(409); }
}
