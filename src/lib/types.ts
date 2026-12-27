export type AgentId = "claude" | "codex" | "grok" | "gemini" | "opencode" | "cursor" | "aider";

export const AGENTS: {
  id: AgentId;
  label: string;
  /** Two-letter mark shown in lists. */
  mark: string;
  bins: string[];
  /** Command typed into the shell to start a new session. */
  launch: string;
  /** Command to resume a past session, if the CLI supports it. */
  resume?: (id: string) => string;
  color: "orange" | "green" | "gray" | "blue" | "purple" | "pink" | "brown";
}[] = [
  { id: "claude", mark: "CC", label: "Claude Code", bins: ["claude"], launch: "claude", resume: (id) => `claude --resume ${id}`, color: "orange" },
  { id: "codex", mark: "CX", label: "Codex", bins: ["codex"], launch: "codex", resume: (id) => `codex resume ${id}`, color: "green" },
  { id: "grok", mark: "GK", label: "Grok", bins: ["grok"], launch: "grok", color: "gray" },
  { id: "gemini", mark: "GE", label: "Gemini", bins: ["gemini"], launch: "gemini", color: "blue" },
  { id: "opencode", mark: "OC", label: "opencode", bins: ["opencode"], launch: "opencode", color: "purple" },
  { id: "cursor", mark: "CU", label: "Cursor Agent", bins: ["cursor-agent"], launch: "cursor-agent", color: "pink" },
  { id: "aider", mark: "AI", label: "Aider", bins: ["aider"], launch: "aider", color: "brown" },
];

export const agentInfo = (id: AgentId) => AGENTS.find((a) => a.id === id)!;

export type SessionStatus = "running" | "waiting" | "stopped" | "completed";

export type GraphAgent = {
  id: string;
  parent: string | null;
  name: string;
  role?: string;
  detail?: string;
  status: SessionStatus | "unknown";
};

export type Session = {
  attention?: "input" | "error";
  approval?: string;
  finishedAt?: number;
  subagents?: GraphAgent[];
  key: string;
  agent: AgentId;
  sessionId?: string;
  title: string;
  firstPrompt?: string;
  cwd?: string;
  pid?: number;
  tty?: string;
  status: SessionStatus;
  startedAt: number;
  updatedAt: number;
  lastMessage?: string;
  lastRole?: "user" | "assistant";
  model?: string;
  transcript?: string;
  live: boolean;
  terminalId?: string;
  terminalName?: string;
  /** Set when Agent Deck opened this agent's tab. */
  launchId?: string;
  note?: string;
};

export type ChatItem = {
  messageId?: string;
  finalReply?: boolean;
  command?: string;
  processId?: number;
  exitCode?: number;
  outputPreview?: string;
  toolError?: boolean;
  callId?: string;
  kind: "user" | "assistant" | "tool" | "result";
  text: string;
  name?: string;
  ts?: number;
};

export type ScanResult = {
  sessions: Session[];
  ghostty: "ok" | "not-running" | "no-permission";
  scannedAt: number;
};
