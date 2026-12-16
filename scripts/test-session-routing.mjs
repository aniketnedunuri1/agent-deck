import assert from "node:assert/strict";
import { test } from "node:test";
import { createCodexMatcher, matchTerminals, sameTarget } from "../src/lib/server/session-routing.ts";

const a = { pid: 1, startedAt: 10000, cwd: "/project", command: "codex" };
const b = { ...a, pid: 2 };
const transcript = (sessionId, startedAt = 10400) => ({
  summary: { sessionId, startedAt, cwd: a.cwd, originator: "codex-tui" }, mtime: 30000,
});
const x = transcript("x"), y = transcript("y");
const empty = new Map();

test("an empty terminal never borrows an older, newly active transcript", () => {
  const match = createCodexMatcher();
  assert.equal(match([a], [transcript("old", 100)], empty, empty).size, 0);
  assert.equal(match([a], [x], empty, empty).get(1), x);
  assert.equal(match([a], [y, x], empty, empty).get(1), x);
  assert.equal(match([a], [y], empty, empty).size, 0);
  assert.equal(match([{ ...a, startedAt: 50000 }], [x], empty, empty).size, 0);
});

test("concurrent launches wait for distinct identities, independent of scan order", () => {
  const match = createCodexMatcher();
  assert.equal(match([a,b], [x], empty, empty).size, 0);
  assert.equal(match([b,a], [y,x], empty, empty).size, 0);
  const titles = new Map([[1,"⠋ Alpha | project"],[2,"Beta | project"]]);
  const names = new Map([["x","Alpha"],["y","Beta"]]);
  const assigned = match([a,b], [y,x], titles, names);
  assert.equal(assigned.get(1), x);
  assert.equal(assigned.get(2), y);
  assert.equal(match([a], [y,x], titles, names).get(1), x);
  titles.set(1, "Beta | project");
  assert.equal(match([a], [y,x], titles, names).size, 0);
});

test("explicit resume beats recency and duplicate resumes are ambiguous", () => {
  const id = "12345678-1234-1234-1234-123456789abc";
  const old = transcript(id, 100);
  const p = { ...a, command: "node /bin/codex resume " + id };
  const match = createCodexMatcher();
  assert.equal(match([p], [x,old], empty, empty).get(1), old);
  assert.equal(match([p,{...p,pid:2}], [x,old], empty, empty).size, 0);
});

test("same-folder tabs, shared prefixes and stale PID links cannot direct a send", () => {
  const s = { ...a, title:"Alpha", live:true, agent:"codex" };
  const tab = {id:"t", cwd:a.cwd, name:"Alpha details"};
  const links = {launches:{}, pids:{1:{terminalId:"t",startedAt:1}}};
  matchTerminals([s], [tab], links);
  assert.equal(s.terminalId, undefined);
  tab.name = "Alpha | project";
  matchTerminals([s,{...s,pid:2}], [tab], links);
  assert.equal(s.terminalId, undefined);
  matchTerminals([s], [tab], links);
  assert.equal(s.terminalId, "t");
  assert.ok(sameTarget(s, {...s}));
  for (const change of [{pid:2},{terminalId:"other"},{startedAt:1},{terminalId:undefined}])
    assert.ok(!sameTarget(s, {...s,...change}));
});
