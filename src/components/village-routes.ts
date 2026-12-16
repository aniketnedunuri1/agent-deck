import type { Mission } from "@/lib/missions";
import type { VillageCharacterProps } from "./village-characters";
import { STATION_ANCHORS, villagePath, type VillagePoint } from "./village-map";
import { unanswered, villageStations, type Post } from "./village-state";

type Station = ReturnType<typeof villageStations>[number];
type Frame = VillagePoint & Required<Pick<VillageCharacterProps, "pose" | "direction">>;
type Leg = { start: VillagePoint; end: VillagePoint; length: number; direction: Frame["direction"] };

export type VillageRoute = Station & {
  station: number;
  questions: Post[];
  attempt: string;
  consumed: ReadonlySet<string>;
  startedAt: number;
  endsAt: number;
  legs: Leg[];
};

const speed = 0.18; // world pixels per millisecond

function journey(from: number, station: number, now: number) {
  const path = villagePath(from, station);
  const legs: Leg[] = [];
  let endsAt = now;
  for (let i = 1; i < path.length; i++) {
    const start = path[i-1], end = path[i];
    const dx = end.x - start.x, dy = end.y - start.y;
    const length = Math.hypot(dx, dy);
    if (!length) continue;
    const west = dx < 0 || (dx === 0 && legs.at(-1)?.direction.endsWith("w"));
    const direction = dy < 0 ? (west ? "nw" : "ne") : (west ? "sw" : "se");
    legs.push({start, end, length, direction});
    endsAt += length / speed;
  }
  // A serial builder can take the parcel at the same workbench.
  if (from === station && station !== 0) endsAt += 600;
  return {legs, startedAt: now, endsAt};
}

// Reconcile once per snapshot. Keep the returned array across polls and sample
// frames using the same monotonic clock. Instant updates consume the handoff.
export function villageRoutes(
  mission: Mission | undefined, posts: Post[], now: number,
  previous: VillageRoute[] = [], instant = false,
): VillageRoute[] {
  const stations = villageStations(mission);
  const open = mission ? unanswered(posts) : [];
  const visible = new Set(stations.map(s => s.role));
  const attemptFor = (role: string) => JSON.stringify([mission?.id, mission?.runId ?? mission?.stageStarted, role]);
  // HQ is always present. Copy its snapshot's run history so displaced
  // builders survive polls without mutating earlier React state.
  const consumed = new Set(previous[0]?.attempt === attemptFor("Planner") ? previous[0].consumed : []);
  return stations.map((s, station) => {
    const questions = open.filter(q => q.author === s.role ||
      (station === 0 && /^Builder \d+$/.test(q.author) && !visible.has(q.author)));
    // A question is a visual cue only. The worker can continue, finish or
    // fail without a reply. Old/off-screen questions mustn't freeze HQ.
    const asking = questions.some(q => q.author === s.role);
    const attempt = attemptFor(s.role);
    const prior = previous.find(r => r.attempt === attempt && r.state === "working");
    const base = {...s, station, questions, attempt, consumed};
    const returning = !prior && consumed.has(attempt);
    if (s.state === "working" && (station === 1 || station === 2)) consumed.add(attempt);
    if (instant || returning || asking || s.state !== "working" || station === 0 ||
        (prior && (prior.station !== station || prior.from !== s.from || prior.sourceRole !== s.sourceRole))) {
      return {...base, legs: [], startedAt: now, endsAt: now};
    }
    // A reassigned slot or interrupted journey settles immediately. Log,
    // heartbeat and board updates must never start the same trip twice.
    if (prior) return {...prior, ...base};
    return {...base, ...journey(s.from, station, now)};
  });
}

export function villageFrame(route: VillageRoute, now: number): Frame {
  const {station, state, questions, role, from} = route;
  const home = STATION_ANCHORS[station];
  const direction = station >= 3 ? "sw" : "se";
  if (now < route.endsAt && state === "working" && now >= route.startedAt) {
    let distance = (now - route.startedAt) * speed;
    for (const leg of route.legs) {
      if (distance < leg.length) {
        const {start, end} = leg;
        const t = distance / leg.length;
        return {
          x: Math.round(start.x + (end.x - start.x) * t),
          y: Math.round(start.y + (end.y - start.y) * t),
          direction: leg.direction, pose: from === 0 ? "walk" : "carry",
        };
      }
      distance -= leg.length;
    }
    if (from === station) return {...home, direction, pose: "carry"};
  }
  const asking = questions.some(q => q.author === role);
  const pose = state === "working" ? (asking ? "wait" : "work") :
    state === "waiting" || state === "blocked" ? "wait" : "idle";
  return {...home, direction, pose};
}
