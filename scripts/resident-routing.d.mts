import type { Profile, Reasoning } from "../src/lib/residents";

export function routePrompt(profile: Pick<Profile, "provider" | "model">, prompt: string, reasoning?: Reasoning):
  { effort: string; reason: string; local: boolean; blocked?: string };
