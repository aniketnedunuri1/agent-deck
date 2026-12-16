import type { Assignment, Crew } from "./mission-agents";
import type { Check, TeamAgent, TeamTask } from "./teams";

export const missionLabels = {
  planning:"Planning", planned:"Approve plan", running:"Building", paused:"Paused", verifying:"Verifying",
  reviewing:"Reviewing", failed:"Blocked", stopped:"Stopped", ready:"Review result", approved:"Approved",
};
export const followUpLimit=2;
export type Job = {
  size?:"small"|"medium"|"large";
  addedByPlanner?:boolean; reason?:string;
  activity?:{kind:"reading"|"editing"|"testing"|"terminal"; marker:number};
  workshop?:number; assignment?:Assignment; title:string; depends:number[]; state:"waiting"|"working"|"done"|"failed"|"built";
  commit?:string; report?:string; error?:string; path?:string;
};
export type Mission = {
  id:string; runId?:string; goal:string; cwd:string; base:string; branch:string; workspace:string;
  capacity?:{batch?:number;cpu?:number|null;pressure?:"normal"|"high"|"unknown";time:number;providers:Partial<Record<TeamAgent,{
    left:number;reset?:number;window:string;rates:{model:string;cost:number;samples:number}[]
  }>>};
  crew?:Crew; builder:TeamAgent; reviewer:TeamAgent; status:keyof typeof missionLabels;
  heartbeat?:number; stageStarted?:number; edits?:Record<number,string[]>;
  created:number; updated:number; jobs:Job[]; error?:string; pausing?:boolean; stopping?:boolean;
  followUpLimit?:number; assessed?:number; replanning?:boolean;
  memory?:string; lesson?:string;
  recheck?:{id:string;time:number;job:number;checks:Check[]};
  head?:string; diff?:string; review?:string; verdict?:string; checks?:Check[]; resolvedMode:TeamTask["resolvedMode"];
  install:boolean; events:{time:number;role:string;text:string;tokens?:number;cost?:number}[];
};
export const activeMission=(m:Pick<Mission,"status">)=>["planning","running","verifying","reviewing"].includes(m.status);
