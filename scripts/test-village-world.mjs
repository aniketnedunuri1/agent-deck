import assert from "node:assert/strict";
import { test } from "node:test";
import { BRIDGE, ROADS, STATION_ANCHORS, WORLD_HEIGHT, WORLD_WIDTH, villagePath } from "../src/components/village-map.ts";

test("every station pair follows continuous painted roads in both directions", () => {
  assert.equal(STATION_ANCHORS.length, 5);
  const edges = ROADS.flatMap(road => road.slice(1).map((p,i) => [road[i], p]));
  for (const from of STATION_ANCHORS.keys()) {
    for (const to of STATION_ANCHORS.keys()) {
      const route = villagePath(from, to);
      assert.deepEqual(route[0], STATION_ANCHORS[from]);
      assert.deepEqual(route.at(-1), STATION_ANCHORS[to]);
      assert.deepEqual(route, villagePath(to, from).reverse());
      assert.equal(new Set(route).size, route.length);
      for (const [i, p] of route.entries()) {
        assert.ok(p.x >= 0 && p.x <= WORLD_WIDTH && p.y >= 0 && p.y <= WORLD_HEIGHT);
        if (i) assert.ok(edges.some(edge => edge.includes(p) && edge.includes(route[i-1])));
      }
      assert.equal(route.includes(BRIDGE[0]) && route.includes(BRIDGE[1]), (from < 3) !== (to < 3));
    }
  }
});

test("direct review skips QA and a workshop handoff avoids HQ", () => {
  for (const builder of [1, 2]) {
    assert.ok(!villagePath(builder, 4).includes(STATION_ANCHORS[3]));
  }
  assert.ok(!villagePath(1, 2).includes(STATION_ANCHORS[0]));
  assert.deepEqual(villagePath(3, 4), STATION_ANCHORS.slice(3));
});

test("invalid or stationary trips never start a walk", () => {
  for (const invalid of [-1, 5, NaN, 1.5, undefined]) {
    assert.deepEqual(villagePath(invalid, 1), []);
    assert.deepEqual(villagePath(2, invalid), []);
  }
  assert.deepEqual(villagePath(2, 2), [STATION_ANCHORS[2]]);
});

test("expanded activity destinations have separate pads connected by painted roads", async()=>{
  const {ACTIVITY_STOPS,activityPath}=await import("../src/components/village-map.ts");
  assert.ok(WORLD_WIDTH>960&&WORLD_HEIGHT>540);
  assert.equal(WORLD_WIDTH/WORLD_HEIGHT,16/9);
  const points=[...STATION_ANCHORS.slice(1,3),...Object.values(ACTIVITY_STOPS).flat()];
  assert.equal(new Set(points).size,8);
  for(const [a,b] of Object.values(ACTIVITY_STOPS))assert.ok(Math.abs(a.x-b.x)>150);
  for(const start of points)for(const end of points) {
    const path=activityPath(start,end);
    assert.equal(path[0],start);
    assert.equal(path.at(-1),end);
    assert.equal(new Set(path).size,path.length);
    for(const [i,p] of path.entries()){
      assert.ok(p.x>0&&p.y>0&&p.x<WORLD_WIDTH&&p.y<WORLD_HEIGHT);
      if(i)assert.ok(ROADS.some(road=>road.includes(p)&&road.includes(path[i-1])&&
        Math.abs(road.indexOf(p)-road.indexOf(path[i-1]))===1));
    }
  }
});
