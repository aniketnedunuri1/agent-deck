import { teamAgents, type TeamAgent } from "./teams";

export type Assignment = {agent:TeamAgent;model:string};
export type Crew = Record<"planner"|"builder"|"reviewer",Assignment>;
export function validAssignment(value:unknown):value is Assignment {
  const a=value as Assignment;
  return !!a && teamAgents.includes(a.agent) && typeof a.model==="string" &&
    (!a.model || /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,99}$/.test(a.model));
}
export function validCrew(value:unknown):value is Crew {
  const crew=value as Crew;
  return !!crew && validAssignment(crew.planner)&&validAssignment(crew.builder)&&validAssignment(crew.reviewer);
}
export function defaultCrew(agent:TeamAgent):Crew {
  const role={agent,model:""};
  return {planner:role,builder:role,reviewer:role};
}
export function assignmentLabel({agent,model}:Assignment) {
  return (agent==="codex"?"Codex":"Claude Code")+(model?" · "+model:"");
}
