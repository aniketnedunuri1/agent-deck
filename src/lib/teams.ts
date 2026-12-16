export const teamAgents = ["codex", "claude"] as const;
export type TeamAgent = typeof teamAgents[number];
export const teamLabels = {
  queued: "Queued", building: "Building", verifying: "Verifying", reviewing: "Reviewing", stopping: "Stopping",
  ready: "Awaiting approval", approved: "Approved", revised: "Changes requested", failed: "Failed", cancelled: "Stopped",
};
export type TeamTask = {
  id: string;
  cwd: string;
  prompt: string;
  builder: TeamAgent;
  reviewer: TeamAgent;
  created: number;
  updated: number;
  status: keyof typeof teamLabels;
  feedback?: string;
  mode?: ReviewMode;
  resolvedMode?: Exclude<ReviewMode, "auto">;
  preview?: string;
  checks?: Check[];
  verdict?: "Changes required" | "Incomplete" | "Checks passed" | "Review only";
  testFiles?: string[];
  autoFix?: boolean;
  firstPass?: { checks: Check[]; review: string; build: string };
  build?: string;
  review?: string;
  error?: string;
};
export const runningTeam = (t: TeamTask) => ["queued", "building", "verifying", "reviewing", "stopping"].includes(t.status);

export const reviewModes = {
  auto: "Auto", code: "Code review", testing: "Testing", browser: "Browser QA", full: "Full QA",
} as const;
export type ReviewMode = keyof typeof reviewModes;
export type Check = {
  name: string;
  status: "passed" | "failed" | "skipped";
  detail: string;
  command?: string;
  exitCode?: number;
  ms?: number;
  screenshot?: string;
};
