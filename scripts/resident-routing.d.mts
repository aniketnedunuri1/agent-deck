import type { Profile, Reasoning } from "../src/lib/residents";

export function routePrompt(profile: Pick<Profile, "provider" | "model"> & Partial<Pick<Profile, "permissions">>, prompt: string, reasoning?: Reasoning):
  { effort: string; reason: string; local: boolean; blocked?: string };
