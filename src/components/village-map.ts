// Projected world pixels. Station indices match villageStations; y is ground level.
export const WORLD_WIDTH = 960;
export const WORLD_HEIGHT = 540;
export type VillagePoint = { x: number; y: number };
const point = (x: number, y: number) => ({ x, y });

export const STATION_ANCHORS = [
  point(144, 304), point(368, 176), point(368, 432), point(656, 304), point(832, 216),
];

const [hq, north, south, qa, review] = STATION_ANCHORS;
const fork = point(464, 296);
export const BRIDGE = [fork, point(568, 348)];
export const ROADS = [
  [hq, point(224, 264), point(224, 248), north],
  [hq, point(224, 344), point(224, 360), south],
  [north, point(496, 240), point(424, 276), fork],
  [south, point(504, 364), point(464, 344), fork],
  BRIDGE,
  [BRIDGE[1], qa],
  [BRIDGE[1], point(680, 404), point(896, 296), point(896, 248), review],
  [qa, review],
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
