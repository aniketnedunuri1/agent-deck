import type { Check, TeamAgent, TeamTask } from "./teams";

export const missionLabels = {
  planning:"Planning", planned:"Approve plan", running:"Building", paused:"Paused", verifying:"Verifying",
  reviewing:"Reviewing", failed:"Blocked", stopped:"Stopped", ready:"Review result", approved:"Approved",
};
export type Job = {
  title:string; depends:number[]; state:"waiting"|"working"|"done"|"failed"|"built";
  commit?:string; report?:string; error?:string; path?:string;
};
export type Mission = {
  id:string; runId?:string; goal:string; cwd:string; base:string; branch:string; workspace:string;
  builder:TeamAgent; reviewer:TeamAgent; status:keyof typeof missionLabels;
  created:number; updated:number; jobs:Job[]; error?:string; pausing?:boolean; stopping?:boolean;
  memory?:string; lesson?:string;
  head?:string; diff?:string; review?:string; verdict?:string; checks?:Check[]; resolvedMode:TeamTask["resolvedMode"];
  install:boolean; events:{time:number;role:string;text:string;tokens?:number;cost?:number}[];
};
export const activeMission=(m:Pick<Mission,"status">)=>["planning","running","verifying","reviewing"].includes(m.status);
