import type { Job, Mission } from "@/lib/missions";
import type { VillageCharacterProps } from "./village-characters";
import { ACTIVITY_STOPS, activityPath, STATION_ANCHORS, villagePath, type VillagePoint } from "./village-map";
import { unanswered, villageStations, type Post } from "./village-state";

type Station = ReturnType<typeof villageStations>[number];
type Frame = VillagePoint & Required<Pick<VillageCharacterProps, "pose" | "direction">>;
type Leg = { begins:number; ends:number; carry:boolean; start: VillagePoint; end: VillagePoint; length: number; direction: Frame["direction"] };

export type VillageRoute = Station & {
  station: number;
  activity?: NonNullable<Job["activity"]>["kind"];
  destination: VillagePoint;
  handoffEnd: number;
  questions: Post[];
  attempt: string;
  consumed: ReadonlySet<string>;
  slots: ReadonlyMap<string,number>;
  heldAt?: number;
  startedAt: number;
  endsAt: number;
  legs: Leg[];
};

function journey(path: VillagePoint[], now: number, speed: number, carry = false) {
  const legs: Leg[] = [];
  let endsAt = now;
  for (let i = 1; i < path.length; i++) {
    const start = path[i-1], end = path[i];
    const dx = end.x - start.x, dy = end.y - start.y;
    const length = Math.hypot(dx, dy);
    if (!length) continue;
    const west = dx < 0 || (dx === 0 && legs.at(-1)?.direction.endsWith("w"));
    const direction = dy < 0 ? (west ? "nw" : "ne") : (west ? "sw" : "se");
    const begins = endsAt;
    endsAt += length / speed;
    legs.push({start, end, length, direction, begins, ends:endsAt, carry});
  }
  return legs;
}

// Finish the parcel delivery or the current road segment before turning.
// Replace the rest of the itinerary, so bursts never build a backlog.
function redirect(prior:VillageRoute, destination:VillagePoint, now:number) {
  const current = prior.legs.find(leg=>leg.begins<=now && leg.ends>now);
  const turn = Math.max(now,prior.handoffEnd,current?.ends ?? now);
  const prefix = prior.legs.filter(leg=>leg.ends>now && leg.ends<=turn);
  const start = prefix.at(-1)?.end ?? (now<prior.handoffEnd ? STATION_ANCHORS[prior.station] : prior.destination);
  const next = journey(activityPath(start,destination),turn,0.31);
  return {startedAt:now, endsAt:next.at(-1)?.ends ?? turn, legs:[...prefix,...next]};
}

// Reconcile once per snapshot. Keep the returned array across polls and sample
// frames using the same monotonic clock. Instant updates consume the handoff.
export function villageRoutes(
  mission: Mission | undefined, posts: Post[], now: number,
  previous: VillageRoute[] = [], instant = false, suspended = false,
): VillageRoute[] {
  const attemptFor = (role: string) => JSON.stringify([mission?.id, mission?.runId ?? mission?.stageStarted, role]);
  const sameRun = previous[0]?.attempt === attemptFor("Planner");
  const slots = new Map(sameRun ? previous[0].slots : []);
  for(const role of slots.keys()) {
    if(mission?.jobs[Number(role.slice(8))-1]?.state!=="working")slots.delete(role);
  }
  // Prefer the currently visible worker if an offscreen job shares its slot.
  const pinned = new Map<string,number>();
  for(const r of previous)if(sameRun && slots.has(r.role))pinned.set(r.role,r.station);
  for(const [role,slot] of slots)if(!pinned.has(role))pinned.set(role,slot);
  const stations = villageStations(mission,pinned);
  const open = mission ? unanswered(posts) : [];
  const visible = new Set(stations.map(s => s.role));
  // HQ is always present. Copy its snapshot's run history so displaced
  // builders survive polls without mutating earlier React state.
  const consumed = new Set(sameRun ? previous[0].consumed : []);
  return stations.map((s, station) => {
    const questions = open.filter(q => q.author === s.role ||
      (station === 0 && /^Builder \d+$/.test(q.author) && !visible.has(q.author)));
    // A question is a visual cue only. The worker can continue, finish or
    // fail without a reply. Old/off-screen questions mustn't freeze HQ.
    const asking = questions.some(q => q.author === s.role);
    const attempt = attemptFor(s.role);
    let prior = previous.find(r => r.attempt === attempt && r.state === "working");
    const builder = station === 1 || station === 2;
    const kind = s.state === "working" && "activity" in s ? s.activity : undefined;
    const activity = kind && (kind === "editing" || Object.hasOwn(ACTIVITY_STOPS,kind)) ? kind : undefined;
    const home = STATION_ANCHORS[station];
    const target = activity && activity !== "editing" ? ACTIVITY_STOPS[activity][station-1] : home;
    // A waiting builder stays put even if tools continue behind a question.
    // A reply often arrives on the Board tab. Preserve the frozen frame
    // until the village becomes visible again, even after the reply.
    const hold = s.state==="working" && prior?.station===station &&
      ((asking && (!instant || (prior.heldAt??now)<prior.endsAt)) ||
       (suspended && prior.heldAt!==undefined));
    const destination = hold && prior ? prior.destination : target;
    const base = {...s, station, questions, attempt, consumed, slots, activity, destination, heldAt:undefined};
    const returning = !prior && consumed.has(attempt);
    if (s.state === "working" && builder) {
      consumed.add(attempt);
      slots.set(s.role,station);
    }
    if (s.state==="working" && prior && prior.station===station) {
      if (hold) return {...prior,...base,heldAt:prior.heldAt ?? now};
      if (prior.heldAt!==undefined) {
        const delay=now-prior.heldAt;
        prior={...prior,startedAt:now,endsAt:prior.endsAt+delay,
          handoffEnd:prior.handoffEnd+delay,
          legs:prior.legs.map(l=>({...l,begins:l.begins+delay,ends:l.ends+delay}))};
      }
    }
    if (instant || returning || asking || s.state !== "working" || station === 0 ||
        (prior && (prior.station !== station || prior.from !== s.from || prior.sourceRole !== s.sourceRole))) {
      return {...base, legs: [], startedAt: now, endsAt: now, handoffEnd:now};
    }
    if (prior) {
      if (prior.destination === destination) return {...prior, ...base};
      return {...prior,...base,...redirect(prior,destination,now)};
    }
    const delivery = journey(villagePath(s.from,station),now,0.18,s.from !== 0);
    const handoffEnd = delivery.at(-1)?.ends ?? now+600;
    const walk = journey(activityPath(home,destination),handoffEnd,0.31);
    return {...base, startedAt:now, handoffEnd, endsAt:walk.at(-1)?.ends ?? handoffEnd,
      legs:[...delivery,...walk]};
  });
}

export function villageFrame(route: VillageRoute, now: number): Frame {
  const {station, state, questions, role, from} = route;
  if(route.heldAt!==undefined) {
    return {...villageFrame({...route,heldAt:undefined},route.heldAt),pose:"wait"};
  }
  const home = route.destination;
  const direction = station >= 3 ? "sw" : "se";
  if (now < route.endsAt && state === "working" && now >= route.startedAt) {
    const leg = route.legs.find(l=>l.begins<=now && now<l.ends);
    if (leg) {
      const {start,end} = leg;
      const t = (now-leg.begins)/(leg.ends-leg.begins);
      return {
        x: Math.round(start.x + (end.x-start.x)*t),
        y: Math.round(start.y + (end.y-start.y)*t),
        direction:leg.direction, pose:leg.carry ? "carry" : "walk",
      };
    }
    if (from === station) return {...STATION_ANCHORS[station], direction, pose:"carry"};
  }
  const asking = questions.some(q => q.author === role);
  const pose = state === "working" ? (asking ? "wait" : "work") :
    state === "waiting" || state === "blocked" ? "wait" : "idle";
  return {...home, direction, pose};
}
