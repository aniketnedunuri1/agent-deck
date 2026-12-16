import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";

export async function runAgent({agent, model="", review, input, cwd, last, stopped, onUsage, onLimit}) {
  if (stopped()) throw new Error("Stopped");
  rmSync(last,{force:true});
  const select=model?["--model",model]:[];
  const args = agent === "codex"
    ? ["exec", ...select, ...(onUsage ? ["--json"] : []), "--color", "never", "--sandbox", review ? "read-only" : "workspace-write",
       "--output-last-message", last, "-"]
    : ["--print", ...select, "--output-format", ...(onLimit?["stream-json","--verbose"]:["json"]), "--strict-mcp-config",
       "--permission-mode", review ? "dontAsk" : "acceptEdits",
       "--tools", review ? "Read,Glob,Grep" : "Read,Glob,Grep,Edit,Write,Bash"];
  const child = spawn(agent, args, {cwd, detached: true, stdio: "pipe"});
  let output = "", errors = "", timedOut = false;
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  let streamed, pending="";
  child.stdout.on("data", text => {
    if(agent==="claude" && onLimit) {
      const lines=(pending+text).split("\n");
      pending=lines.pop();
      for(const line of lines) {
        let event;
        try {event=JSON.parse(line);} catch {continue;}
        if(event?.type==="rate_limit_event")onLimit(event.rate_limit_info);
        if(event?.type==="result")streamed=event;
      }
      pending=pending.slice(-2_000_000);
    }
    if (agent === "claude" || onUsage) output = (output + text).slice(-2_000_000); });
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
    if (timedOut) throw new Error("The agent reached its 30-minute limit.");
    if (stopped()) throw new Error("Stopped");
    let reply;
    if (agent === "claude") {
      let response;
      try { response = streamed??JSON.parse(pending.trim()||output); } catch { /* report invalid output below */ }
      if (response?.is_error) throw new Error(response.result || "Claude reported an error.");
      reply = response?.result;
      if (response?.usage) onUsage?.(response.usage,response.total_cost_usd);
    }
    if (agent === "codex" && onUsage) {
      for (const line of output.split("\n")) {
        let event;
        try { event = JSON.parse(line); } catch { continue; }
        if (event.type === "turn.completed" && event.usage) onUsage(event.usage);
      }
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
