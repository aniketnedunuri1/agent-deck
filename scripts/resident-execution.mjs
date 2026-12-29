import { execFileSync } from "node:child_process";
import { totalmem } from "node:os";

// Shared by the local SQLite worker and the supervised outbound process.
// Keep the runner independent of the database and the web service's secrets.
export async function executeTurn(work, controller, runTurn, now, report) {
  const {signal} = controller;
  const started = now();
  const timeout = setTimeout(() => controller.abort(Error("Time limit exceeded (15 min).")), 15 * 60_000);
  const result = {answer:"", error:"", inputTokens:null, outputTokens:null};
  let lastEvent = started;
  const heartbeat = setInterval(() => {
    const time = now();
    if (!signal.aborted && time - lastEvent >= 30_000) {
      report(new Date(time).toISOString().slice(11,19) + " UTC  Still running · " +
        Math.floor((time - started) / 1000) + "s elapsed · waiting for the next update");
    }
  }, 30_000);
  function onActivity(message) {
    if (signal.aborted || typeof message !== "string") return;
    lastEvent = now();
    const stamp = new Date(lastEvent).toISOString().slice(11,19);
    report(stamp + " UTC  " + message.slice(0,100));
  }
  function onUsage(usage) {
    for (const key of ["inputTokens","outputTokens"]) {
      if (Number.isSafeInteger(usage?.[key]) && usage[key] >= 0) result[key] = usage[key];
    }
  }
  try {
    const text = await runTurn({...work,signal,onActivity,onUsage});
    signal.throwIfAborted();
    if (typeof text !== "string" || !text.trim()) throw Error("The provider returned an empty response.");
    result.answer = text.trim().slice(0,100000);
  } catch (error) {
    if (!signal.aborted && error?.code === "PROVIDER_LIMIT") {
      const retry = Number.isSafeInteger(error.retryAfterMs) ? error.retryAfterMs : 300_000;
      result.retryAfterMs = Math.max(1000,Math.min(7*86_400_000,retry));
    }
    result.error = String(signal.reason?.message || error?.message || "").trim().slice(0,2000) || "Provider failed.";
  } finally {
    clearInterval(heartbeat);
    clearTimeout(timeout);
  }
  return {...result, durationMs:Math.max(0,now()-started)};
}

// Keep the numeric budget for older outbound brokers. At elevated pressure
// budget one start per heartbeat, without capping the number already active.
export function macMemory(level) {
  if (level === "1") return {availableMemory:totalmem()};
  if (level === "2") return {availableMemory:768 * 1024 ** 2, pressure:"elevated"};
  if (level === "4") return {availableMemory:0, pressure:"critical"};
}

export function memorySample(value) {
  return typeof value === "number" ? {availableMemory:value} : value;
}

export function hostMemory() {
  // On macOS free pages exclude reclaimable caches. Use the pressure
  // signal used by Missions and pace starts so the OS can react.
  if (process.platform === "darwin") {
    try {
      const level = execFileSync("/usr/sbin/sysctl",["-n","kern.memorystatus_vm_pressure_level"],
        {timeout:500,encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim();
      const sample = macMemory(level);
      if (sample) return sample;
    } catch { /* Fall back to the process budget. */ }
  }
  return {availableMemory:process.availableMemory()};
}
