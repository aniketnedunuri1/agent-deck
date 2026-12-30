import { codexHelp } from "./fixtures/codex-help.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { runTurn } from "./resident-provider.mjs";

// Hold each actual subprocess at a barrier. Counting starts alone wouldn't prove overlap.
const fakeCodex = `#!/usr/bin/env node
if (process.argv.includes("--help")) { console.log(${JSON.stringify(codexHelp)}); process.exit(); }
const fs = require("node:fs");
const args = process.argv.slice(2);
const prompt = fs.readFileSync(0, "utf8").split("user: ").at(-1);
const output = args[args.indexOf("--output-last-message") + 1];
process.once("SIGTERM", () => {
  fs.writeFileSync(__dirname + "/stopped", prompt);
  process.exit(1);
});
fs.appendFileSync(__dirname + "/calls", JSON.stringify({prompt, args, output, cwd:process.cwd()}) + "\\n");
setTimeout(() => process.exit(1), 30000);
setInterval(() => {
  if (!fs.existsSync(__dirname + "/release")) return;
  fs.writeFileSync(output, "Reply to " + prompt);
  process.exit(0);
}, 20);
`;

async function waitFor(condition) {
  const deadline = Date.now() + 10_000;
  while (!condition()) {
    if (Date.now() > deadline) assert.fail("Timed out waiting for " + condition);
    await sleep(20);
  }
}

test("ten read-only Codex processes share a cloud checkout and cancellation frees one slot", async t => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "resident-load-")));
  const before = process.env;
  t.after(() => {
    process.env = before;
    rmSync(root, {recursive:true, force:true});
  });
  const workspace = path.join(root, "checkout");
  mkdirSync(workspace);
  // Never fall through to a real CLI, even if the stub fails.
  symlinkSync(process.execPath, path.join(root, "node"));
  writeFileSync(path.join(root, "codex"), fakeCodex, {mode:0o700});
  process.env = { HOME:root, CODEX_HOME:root, PATH:root, TMPDIR:root, DECK_RESIDENTS_DIR:root, DECK_WORKSPACE:workspace };
  const { mutate, snapshot, runWorker, needsWorker } = await import("./residents.mjs?load");
  const threads = Array.from({length:11}, (_, i) => {
    const thread = mutate({action:"create", profile:{
      name:"Reader " + i, provider:"codex", model:"", folder:"", instructions:"",
      memory:"", routine:"", intervalMinutes:0, dailyLimit:null,
    }});
    const request = {action:"send", thread, prompt:"task-" + i, requestId:"request-" + i};
    mutate(request);
    mutate(request);
    return thread;
  });
  const log = path.join(root, "calls");
  // A child can create the log before its first append is visible. During
  // polling, only parse newline-terminated records. Check the tail at rest.
  const calls = () => existsSync(log) ? readFileSync(log, "utf8").split("\n").slice(0,-1).map(line => JSON.parse(line)) : [];
  const turns = i => snapshot(threads[i]).turns;
  const stop = new AbortController();
  const worker = runWorker(runTurn, {signal:stop.signal, tickMs:10, availableMemory:() => 16 * 1024 ** 3});
  try {
    await waitFor(() => calls().length >= 10);
    assert.equal(calls().length, 10);
    assert.equal(needsWorker(), false);
    assert.equal(await runWorker(runTurn, {signal:AbortSignal.timeout(500), tickMs:10}), false);
    assert.equal(snapshot().capacity.running, 10);
    assert.equal(snapshot().capacity.queued, 1);
    for (let i = 0; i < 10; i++) assert.equal(turns(i)[0].status, "running");
    assert.equal(turns(10)[0].status, "queued");

    mutate({action:"stop", id:turns(0)[0].id});
    await waitFor(() => calls().length >= 11);
    assert.equal(readFileSync(path.join(root, "stopped"), "utf8"), "task-0");
    assert.equal(turns(0)[0].status, "stopped");
    assert.equal(snapshot().capacity.queued, 0);
    for (let i = 1; i <= 10; i++) assert.equal(turns(i)[0].status, "running");
    writeFileSync(path.join(root, "release"), "");
    await waitFor(() => snapshot().capacity.running === 0);
  } finally {
    stop.abort();
    await worker;
  }

  assert.ok(readFileSync(log,"utf8").endsWith("\n"));
  const jobs = calls();
  assert.equal(jobs.length, threads.length);
  assert.equal(new Set(jobs.map(job => job.output)).size, jobs.length);
  for (const {args, cwd, output} of jobs) {
    assert.equal(cwd, workspace);
    assert.ok(args.includes("--ephemeral"));
    assert.equal(args.includes("--sandbox"), false);
    assert.ok(args.includes('default_permissions="deck-read"'));
    assert.ok(!existsSync(output));
  }
  for (const i of threads.keys()) {
    const results = turns(i);
    assert.equal(results.length, 1);
    assert.equal(results[0].status, i ? "completed" : "stopped");
    assert.equal(results[0].answer, i ? "Reply to task-" + i : "");
  }
});
