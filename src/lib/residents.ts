export type Provider = "codex" | "claude" | "compatible";
export type Runner = "exec" | "native";
export type Reasoning = "auto" | "default" | "low" | "medium" | "high";

export type RuntimeSettings = {
  provider: "codex" | "claude";
  model: string;
  cliOnly: boolean;
  maxConcurrent: number;
};

export type Permissions = {
  mac?: string; desktop?: string; direct?: true;
  config: "personal" | "isolated";
  files: "read" | "write";
  mcp: "restricted" | "inherit";
  servers: string[];
};
export type Personal = { desktop?: string; mac?: string; model: string; effort: string; servers: string[] };
export type WriteApproval = { desktop?: string; direct?: true; mac?: string; taskId: string; cwd: string; prompt: string; remember?: boolean };
export type CommandApproval = { tool?: boolean; id: string; taskId: string; command: string; cwd: string; expires: number };

export type Profile = {
  runner: Runner;
  permissions: Permissions;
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

export type FolderAccess = { folder: string; files: "read" | "write"; internet: boolean; verify: boolean; revision: number };
export type Resident = Profile & {
  chat?: boolean;
  access?: FolderAccess[];
  projects: string[];
  id: string;
  paused: boolean;
  nextRun: number | null;
  providerLimitedUntil: number | null;
  runsToday: number;
};

export type Room = { id: string; name: string; members: string[] };
export type Execution = "local" | "cloud";
export type Repository = { id: number; name: string; branch: string; revoked?: boolean };
export type Routing = {
  repositories?: Repository[];
  routing?: boolean;
  mac?: { device: string; grants: string[]; online: boolean;
    capabilities: { projectId: string; provider: string; files: string }[] };
};
type Binding = { execution?: Execution; device?: string; routeRevision?: number; projectId?: string };
export type SessionSummary = Binding & {
  context?: number;
  pinned: 0 | 1; archived: 0 | 1; general: 0 | 1;
  thread: string; taskId: string; project: string; title: string; owner: string;
  provider: Provider; updatedAt: number;
  control: "agent" | "operator" | "expired";
  status: Turn["status"] | "idle" | "paused" | "blocked" | "approval";
};
export type SessionControl = {
  state: "agent" | "draining" | "operator" | "expired";
  revision: number;
  mine: boolean;
  returnedAt?: number | null;
};
export type WorkspaceStep = "sync" | "apply" | "prepare" | "push" | "pull" | "merge" | "close";
type Delivery = { repo: string; head: string; parent: string; title: string; pushed?: boolean; number?: number; merged?: boolean };
type WorkspaceReview = { id: string; expires: number; review: {
  step: WorkspaceStep; project: string; branch: string; target: string; base: string;
  request: string; checkout: string; sourceBranch: string; control?: number; diff?: string; edits?: string; repo?: string; deleted?: string[];
} };
export type ForgeRoute = Pick<Resident, "id" | "provider" | "model" | "runner" | "permissions"> & {
  access?: FolderAccess;
  writeGrant: string | null;
  personal: Pick<Personal, "model" | "effort"> | null;
};
type Specialist = Pick<Resident, "id" | "name" | "provider" | "model" | "instructions">;
type Brief = { helper: string; brief: string; after: number[]; route?: Specialist; effort?: string };
export type Proposal = { goal: string; budget: number; steps: Brief[] };
export type LeadPlan = Omit<Proposal, "steps"> & {
  source: string; remaining: number; revision: number;
  state: "active" | "paused" | "cancelled" | "completed" | "incomplete" | "saved";
  events: { decision: string; at: number }[];
  steps: (Omit<Required<Brief>, "route"> & {
    route: Omit<Specialist, "instructions">;
    available: boolean; turnId: string; taskId?: string; status: Turn["status"];
    activity?: string; error?: string; excerpt?: string;
  })[];
};
export type Task = Binding & {
  checkout?: { branch:string; head:string; changed:number; checkedAt:number };
  reconcile?: boolean;
  recovery?: { other: true; host: Execution } | { other?: false; host: Execution; isolated: boolean;
    turnId: string; attempt: string | null; changed: number | null; head: string | null; queued: number };
  transfer?: { delivery?:boolean; number?:number; checks?:string[]; tests?:string[]; allowMain?:boolean; ready?:boolean;
    merged?:string; main?:boolean; id:string; stage:string; busy:boolean; interrupted:boolean; target:Execution; repo:Repository;
    branch:string; error?:string; commit?:string;
    review?:{ diff?:string; files:string[]; commits:string[]; base:string; head:string; tree:string; remote:string; branch:string } };
  proposal?: Proposal;
  plan?: LeadPlan;
  pinned?: 0 | 1;
  archived?: 0 | 1;
  forgeBrief?: string;
  control?: SessionControl;
  native: { desktop?: boolean; direct?: boolean; mac?: boolean; model: string; state: "ready" | "blocked"; revision: number } | null;
  worktree: { taskBranch?: string; delivery?: Delivery; review?: WorkspaceReview; cleaning?: number; path: string; base: string; diff: string; checks: string; state: string } | null;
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
  summary?: number;
  audience?: string | null;
  createdAt?: number;
  id: string;
  thread: string;
  sourceTurnId: string;
  text: string;
  revision: number;
};
export type PRPreview = { repo: string; branch: string; base: string; tree: string | null; diff?: string };
export type PRUpdate = Omit<PRPreview, "diff"> & { number: number };
export type Turn = {
  handoff?: "planner" | "implementation";
  imageCount?: number;
  repair?: boolean;
  verification?: { status: "passed" | "failed" | "blocked"; summary: string; output: string };
  prUpdate?: Pick<PRUpdate, "repo" | "branch" | "number"> & { head?: string; issue?: string };
  controllerRevision?: number | null;
  sequence: number;
  runner: Runner;
  permissions: Permissions;
  id: string;
  thread: string;
  taskId: string;
  agent: string;
  prompt: string;
  answer: string;
  source: "user" | "routine" | "group";
  status: "queued" | "running" | "completed" | "failed" | "stopped";
  progress?: {
    note?: string;
    checks?: { label: string; state: "running" | "passed" | "failed" | "ended"; pass?: number; fail?: number; skipped?: number }[];
    files?: { name: string; add?: number; del?: number; fresh?: boolean; patch?: string }[];
    total?: number;
  };
  trace?: string;
  activity: string;
  error: string;
  createdAt: number;
  provider: Provider;
  model: string;
  resolvedModel?: string | null;
  effort: string;
  reason: string;
  local: number;
  parentTask?: string | null;
  totalMs?: number | null;
  queueMs?: number | null;
  setupMs?: number | null;
  answerReadyMs?: number | null;
  firstAnswerMs?: number | null;
  firstActivityMs?: number | null;
  durationMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  rating: number | null;
};
export type Delegation = {
  planSource?: string;
  sourceTurnId: string | null;
  result?: string;
  available: boolean;
  parentThread: string;
  parentTaskId: string;
  childThread: string;
  childTaskId: string;
  turnId: string;
  status: Turn["status"];
  activity: string;
};
export type SharedProject = { group?: string; repository?: Repository; projectId?: string; name: string; folder: string };
export type Snapshot = Routing & {
  autoForge?: boolean;
  defaultEdits?: boolean;
  projects?: SharedProject[];
  forge: ForgeRoute | null;
  folderOnly: boolean;
  writeGrant: string | null;
  approvals: CommandApproval[];
  project: string | null;
  personal: Personal | null;
  host: { name: string; outbound: boolean; links: string[] };
  delegations: Delegation[];
  settings: RuntimeSettings;
  capacity: { running: number; queued: number; memoryLimited: boolean; pressure?: "elevated" | "critical" };
  agents: Resident[];
  rooms: Room[];
  tasks: Task[];
  facts: Fact[];
  suggestions?: { sourceTurnId: string; text: string; createdAt: number }[];
  inherited?: { summary?: number; id: string; text: string; audience: string; updated: number }[];
  turns: Turn[];
  online: boolean;
  expected: boolean;
};
type ExpectedRoute = Pick<Profile, "folder" | "provider" | "model" | "runner" | "permissions">;
export type Action =
  | { action: "resumeWrite"; thread: string; taskId: string; project: string; controlRevision?: number;
      routeRevision: number; turnId: string; attempt: string; queued: number; confirmed: true }
  | { action:"handoff"; thread:string; project:string; taskId:string; routeRevision:number;
      execution?:Execution; decision:string; repository?:Repository; consent?:boolean; operationId?:string; tree?:string; commit?:string; confirmation?:string; destination?:string }
  | { action: "disconnectRepository"; project: string; repositoryId: number }
  | { action: "chooseHost"; thread: string; project: string; taskId: string; execution: Execution; routeRevision: number }
  | { action: "chat"; provider: "codex" | "claude"; project: string }
  | { action: "folderAccess"; thread: string; access: FolderAccess }
  | { action: "coordinate"; decision: "approve" | "pause" | "resume" | "cancel" | "save"; thread: string; taskId: string;
      project: string; source: string; controlRevision?: number; revision?: number; request?: string; plan?: Proposal;
      checkpointRevision?: number; summary?: string }
  | { action: "revokeWrite" | "limitFolder"; thread: string; project: string; writeGrant: string }
  | { action: "workspace" | "cancelWorkspaceReview"; thread: string; taskId: string; project: string; controlRevision?: number;
      step: WorkspaceStep; request: string; decision?: string }
  | { action: "decideCommand"; thread: string; project: string; taskId: string; id: string; allow: boolean; controlRevision: number }
  | { action: "intervene" | "renewControl" | "returnControl" | "resumeChat"; thread: string; taskId: string; project: string; controlRevision: number }
  | { action: "addProject"; thread: string; folder: string; expectedRoute: ExpectedRoute }
  | { action: "revokeProject"; thread: string; folder: string }
  | { action: "settings"; settings: RuntimeSettings }
  | { action: "create"; execution?: Execution; requestId?: string; profile: Profile }
  | { action: "edit"; id: string; profile: Profile; expectedRoute: ExpectedRoute }
  | { action: "group"; name: string; members: string[] }
  | { action: "organizeTask"; thread: string; project: string; id: string;
      change: "pin" | "unpin" | "archive" | "restore" | "rename"; title?: string; expectedTitle?: string }
  | { action: "newTask"; thread: string; generalId: string; title: string; objective: string }
  | ({ action: "checkpoint" } & Omit<Task, "native" | "worktree" | "latestTurnId" | "reasoning">)
  | { action: "resetNative"; controlRevision?: number; thread: string; taskId: string; revision: number }
  | ({ action: "reasoning" } & Pick<Task, "id" | "thread" | "reasoning" | "revision">)
  | ({ action: "rate" } & Pick<Turn, "id" | "rating">)
  | ({ action: "shareMemory"; audience: string } & Pick<Fact, "thread" | "id" | "revision">)
  | ({ action: "dismissMemory" } & Pick<Fact, "thread" | "sourceTurnId">)
  | ({ action: "remember" | "acceptMemory"; summary?: boolean } & Pick<Fact, "thread" | "sourceTurnId" | "text">)
  | ({ action: "editFact" } & Omit<Fact, "sourceTurnId">)
  | ({ action: "forget" } & Pick<Fact, "thread" | "id" | "revision">)
  | { action: "assignForge"; controlRevision?: number; thread: string; taskId: string; project: string;
      sourceTurnId: string; prompt: string; requestId: string; route: ForgeRoute }
  | { action: "delegate"; controlRevision?: number; thread: string; taskId: string; prompt: string; requestId: string;
      expectedRoutes: Pick<Resident, "id" | "provider" | "model">[] }
  | { action: "send"; alongside?: boolean; independent?: boolean; execution?: Execution; routeRevision?: number; useDefaultEdits?: boolean; images?: string[]; accessRevision?: number; prApproval?: PRUpdate; controlRevision?: number; thread: string; taskId: string; prompt: string; requestId: string;
      runner: Runner; permissions: Permissions; expectedContext?: string; expectedPersonal?: Pick<Personal, "model" | "effort">; writeGrant?: string; writeApproval?: WriteApproval;
      expectedRoutes: Pick<Resident, "id" | "provider" | "model">[]; reasoning: Reasoning }
  | { action: "retry"; accessRevision?: number; controlRevision?: number; id: string; runner: Runner; permissions: Permissions; writeGrant?: string; writeApproval?: WriteApproval }
  | { action: "pause" | "resume" | "stop"; id: string };

export type Save = (operation: Action, onCreated?: (id: string) => void) => Promise<boolean>;
