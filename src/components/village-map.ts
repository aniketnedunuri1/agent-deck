// Projected world pixels. Station indices match villageStations; y is ground level.
export const WORLD_WIDTH = 1344;
export const WORLD_HEIGHT = 756;
export type VillagePoint = { x: number; y: number };
const point = (x: number, y: number) => ({ x, y });

export const STATION_ANCHORS = [
  point(144, 304), point(368, 176), point(368, 432), point(656, 304), point(832, 216),
];

const [hq, north, south, qa, review] = STATION_ANCHORS;
const fork = point(464, 296);
export const BRIDGE = [fork, point(568, 348)];
const junction = point(680,404);
const east = point(896,296);
const plaza = point(1056,376);
export const LANDMARKS = {
  reading: point(1144,268),
  terminal: point(1144,580),
  testing: point(752,620),
};
const stops = (p:VillagePoint) => [point(p.x-88,p.y+44), point(p.x+88,p.y+44)];
export const ACTIVITY_STOPS = {
  reading: stops(LANDMARKS.reading),
  terminal: stops(LANDMARKS.terminal),
  testing: stops(LANDMARKS.testing),
};

export const ROADS = [
  [hq, point(224, 264), point(224, 248), north],
  [hq, point(224, 344), point(224, 360), south],
  [north, point(496, 240), point(424, 276), fork],
  [south, point(504, 364), point(464, 344), fork],
  BRIDGE,
  [BRIDGE[1], qa],
  [BRIDGE[1], junction, east, point(896, 248), review],
  [qa, review],
  [east, plaza],
  [plaza, ACTIVITY_STOPS.reading[0], LANDMARKS.reading, ACTIVITY_STOPS.reading[1]],
  [plaza, point(1256,476), point(1256,612), ACTIVITY_STOPS.terminal[1], LANDMARKS.terminal, ACTIVITY_STOPS.terminal[0]],
  [junction, point(584,452), point(584,536), LANDMARKS.testing, ACTIVITY_STOPS.testing[0]],
  [ACTIVITY_STOPS.terminal[0], point(952,572), ACTIVITY_STOPS.testing[1], LANDMARKS.testing],
];

// The two workshops form a ring with HQ and the bridgehead. Explicit itineraries
// keep ties symmetric, so a return trip follows exactly the same paving.
const [toNorth, toSouth, northFork, southFork, crossing, toQA, bypassQA, toReview] = ROADS;
const join = (...legs: VillagePoint[][]) =>
  legs.flatMap((leg, i) => i ? leg.slice(1) : leg);
const across = [join(toNorth, northFork, crossing), join(northFork, crossing),
  join(southFork, crossing)];

export function villagePath(from: number, to: number): VillagePoint[] {
  if (![from, to].every(i => Number.isInteger(i) && STATION_ANCHORS[i])) return [];
  if (from === to) return [STATION_ANCHORS[from]];
  if (from > to) return villagePath(to, from).reverse();
  if (to === 4) return from === 3 ? [...toReview] : join(across[from], bypassQA);
  if (to === 3) return join(across[from], toQA);
  if (from === 0) return [...(to === 1 ? toNorth : toSouth)];
  return join(northFork, [...southFork].reverse());
}

// Activity trips can begin at any bend. Use the very same vertices as the
// painted roads, measuring distance so extra bends don't penalize a shortcut.
const neighbors = new Map<VillagePoint, VillagePoint[]>();
for (const road of ROADS) {
  road.forEach((p,i) => neighbors.set(p, [
    ...(neighbors.get(p) ?? []), ...[road[i-1],road[i+1]].filter(Boolean),
  ]));
}

export function activityPath(start:VillagePoint, end:VillagePoint) {
  const paths = new Map([[start, {length:0, points:[start]}]]);
  const pending = new Set([start]);
  while (pending.size) {
    const here = [...pending].sort((a,b)=>paths.get(a)!.length-paths.get(b)!.length)[0];
    pending.delete(here);
    const path = paths.get(here)!;
    if (here === end) return path.points;
    for (const next of neighbors.get(here) ?? []) {
      const length = path.length + Math.hypot(next.x-here.x,next.y-here.y);
      if (length >= (paths.get(next)?.length ?? Infinity)) continue;
      paths.set(next,{length,points:[...path.points,next]});
      pending.add(next);
    }
  }
  throw new Error("Disconnected village road");
}
