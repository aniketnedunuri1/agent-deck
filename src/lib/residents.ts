export type Provider = "codex" | "claude" | "compatible";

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
};
export type Snapshot = {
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
  | { action: "edit"; id: string; profile: Profile }
  | { action: "group"; name: string; members: string[] }
  | { action: "newTask"; thread: string; generalId: string; title: string; objective: string }
  | ({ action: "checkpoint" } & Omit<Task, "latestTurnId">)
  | ({ action: "remember" } & Pick<Fact, "thread" | "sourceTurnId" | "text">)
  | ({ action: "editFact" } & Omit<Fact, "sourceTurnId">)
  | ({ action: "forget" } & Pick<Fact, "thread" | "id" | "revision">)
  | { action: "send"; thread: string; taskId: string; prompt: string; requestId: string }
  | { action: "pause" | "resume" | "stop" | "retry"; id: string };

export type Save = (operation: Action) => Promise<boolean>;
