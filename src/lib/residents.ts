export type Provider = "codex" | "claude" | "compatible";
export type Reasoning = "auto" | "default" | "low" | "medium" | "high";

export type RuntimeSettings = {
  provider: "codex" | "claude";
  model: string;
  cliOnly: boolean;
  maxConcurrent: number;
};

export type Profile = {
  name: string;
  instructions: string;
  memory: string;
  provider: Provider;
  model: string;
  folder: string;
  dailyLimit: number | null;
  routine: string;
  intervalMinutes: number;
};

export type Resident = Profile & {
  id: string;
  paused: boolean;
  nextRun: number | null;
  providerLimitedUntil: number | null;
  runsToday: number;
};

export type Room = { id: string; name: string; members: string[] };
export type Task = {
  id: string;
  thread: string;
  title: string;
  objective: string;
  progress: string;
  evidence: string;
  decisions: string;
  nextActions: string;
  reasoning: Reasoning;
  revision: number;
  latestTurnId: string | null;
};
export type Fact = {
  id: string;
  thread: string;
  sourceTurnId: string;
  text: string;
  revision: number;
};
export type Turn = {
  id: string;
  thread: string;
  taskId: string;
  agent: string;
  prompt: string;
  answer: string;
  source: "user" | "routine" | "group";
  status: "queued" | "running" | "completed" | "failed" | "stopped";
  activity: string;
  error: string;
  createdAt: number;
  provider: Provider;
  model: string;
  effort: string;
  reason: string;
  local: number;
  durationMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  rating: number | null;
};
export type Delegation = {
  available: boolean;
  parentThread: string;
  parentTaskId: string;
  childThread: string;
  childTaskId: string;
  turnId: string;
  status: Turn["status"];
  activity: string;
};
export type Snapshot = {
  host: { name: string; outbound: boolean; links: string[] };
  delegations: Delegation[];
  settings: RuntimeSettings;
  capacity: { running: number; queued: number; memoryLimited: boolean };
  agents: Resident[];
  rooms: Room[];
  tasks: Task[];
  facts: Fact[];
  turns: Turn[];
  online: boolean;
  expected: boolean;
};
export type Action =
  | { action: "settings"; settings: RuntimeSettings }
  | { action: "create"; profile: Profile }
  | { action: "edit"; id: string; profile: Profile; expectedRoute: Pick<Profile, "provider" | "model"> }
  | { action: "group"; name: string; members: string[] }
  | { action: "newTask"; thread: string; generalId: string; title: string; objective: string }
  | ({ action: "checkpoint" } & Omit<Task, "latestTurnId" | "reasoning">)
  | ({ action: "reasoning" } & Pick<Task, "id" | "thread" | "reasoning" | "revision">)
  | ({ action: "rate" } & Pick<Turn, "id" | "rating">)
  | ({ action: "remember" } & Pick<Fact, "thread" | "sourceTurnId" | "text">)
  | ({ action: "editFact" } & Omit<Fact, "sourceTurnId">)
  | ({ action: "forget" } & Pick<Fact, "thread" | "id" | "revision">)
  | { action: "delegate"; thread: string; taskId: string; prompt: string; requestId: string;
      expectedRoutes: Pick<Resident, "id" | "provider" | "model">[] }
  | { action: "send"; thread: string; taskId: string; prompt: string; requestId: string;
      expectedRoutes: Pick<Resident, "id" | "provider" | "model">[]; reasoning: Reasoning }
  | { action: "pause" | "resume" | "stop" | "retry"; id: string };

export type Save = (operation: Action) => Promise<boolean>;
