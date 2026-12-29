import type { Profile, Reasoning, Task, Turn } from "../src/lib/residents";

export const teamRequest: string;
export type RoutingContext = { fields: string[]; version: string };
export function memoryRequest(text: string): boolean;
export function isContinuation(prompt: string): boolean;
export function routingContext(task: Task, latest?: Turn): RoutingContext;
export function routePrompt(profile: Pick<Profile, "provider" | "model"> & Partial<Pick<Profile, "name" | "permissions">>, prompt: string, reasoning?: Reasoning, context?: RoutingContext, allowMemory?: boolean):
  { effort: string; reason: string; local: boolean; blocked?: string };
export function suggestPR(prompt: string): number | null;
export function conversationIntent(prompt: string): "follow" | "ask" | "stop" | "correction" | "job" | "question";
