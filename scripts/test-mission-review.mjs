import test from "node:test";
import assert from "node:assert/strict";
import { outcome, missionProgress } from "../src/lib/mission-summary.ts";

const round2="VERDICT: CHANGES REQUIRED\nThe three previously reported findings are resolved.\n### Findings\n1. **Interrupted QA**\n2. **Offscreen rendering**\n### Verification\n- **Passed:** tests\n- **Unverified:** browser";
const round3="VERDICT: PASS\nBoth reported findings are resolved.\n- **Interrupted QA:** passed";
const mission={jobs:[],events:[],review:round2,checks:[]};

test("review 2 separates explicit resolutions from newly reported issues",()=>{
  const r=outcome(mission);
  assert.deepEqual(r.findings,["Interrupted QA","Offscreen rendering"]);
  assert.equal(r.resolved,3);
  assert.equal(outcome({...mission,review:"VERDICT: PASS"}).resolved,0);
});
test("review 3 separates a passing review from a missing compiler",()=>{
  const r=outcome({...mission,review:round3,checks:[{name:"Tests",status:"failed",detail:"spawnSync ./node_modules/.bin/tsc ENOENT"}]});
  assert.equal(r.resolved,2);
  assert.deepEqual(r.findings,[]);
  assert.ok(r.setup);
  assert.equal(r.unresolved,true);
  assert.equal(r.suggestion,"");
});
test("review 4 keeps assertion failures actionable and long reports complete",()=>{
  const r=outcome({...mission,review:round2+"\n"+"a".repeat(4100)+"\nFinal evidence",checks:[{name:"Tests",status:"failed",detail:"AssertionError: SVG attribute order"}]});
  assert.ok(!r.setup);
  assert.ok(r.unresolved);
  assert.match(r.suggestion,/Final evidence[\s\S]*AssertionError/);
});
test("structured findings distinguish carried, resolved and newly discovered issues",()=>{
  const review='VERDICT: CHANGES REQUIRED\nFINDINGS: [{"id":"A","status":"resolved","title":"old"},{"id":"B","status":"open","title":"existing"},{"id":"C","status":"new","title":"recent","severity":"high","location":"file.ts:2"}]';
  const r=outcome({...mission,review});
  assert.equal(r.resolved,1);
  assert.deepEqual(r.findings,["existing","recent"]);
  assert.equal(r.items[1].location,"file.ts:2");
  assert.deepEqual(outcome({...mission,review:"VERDICT: CHANGES REQUIRED\nFINDINGS: invalid\n1. **Real issue**"}).findings,["Real issue"]);
});
test("legacy plan count excludes appended jobs and planner follow-ups",()=>{
  const m={...mission,events:[{role:"Planner",text:'[{"title":"one"}]'}],jobs:[{state:"done"},{state:"done",addedByPlanner:true},{state:"done"}]};
  assert.equal(missionProgress(m).counts,"1/1 planned · 1/1 follow-ups · 1/1 revisions");
});
