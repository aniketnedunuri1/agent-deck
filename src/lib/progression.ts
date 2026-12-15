import type { AgentId } from "./types";

export const rewards = {
  test: { label: "Tests passed", xp: 25, trait: "Guardian" },
  commit: { label: "Commit", xp: 50, trait: "Builder" },
  fix: { label: "Verified fix", xp: 20, trait: "Bug hunter" },
  merge: { label: "Merged PR", xp: 100, trait: "Integrator" },
  deploy: { label: "Deployment", xp: 150, trait: "Shipper" },
} as const;
export type Reward = keyof typeof rewards;
export const rewardKeys = Object.keys(rewards) as Reward[];
export const stages = ["Egg", "Baby", "Rookie", "Advanced", "Elite", "Legendary"] as const;
export const thresholds = [0, 10, 50, 200, 500, 1000];
export const species = ["Ember", "Sprout", "Orbit", "Mochi", "Pip", "Clover", "Morel", "Buzz", "Echo", "Ripple", "Maple", "Bloom"];
export const rarities = ["Common", "Uncommon", "Rare", "Epic", "Legendary", "Shiny"];
export const odds = [60, 25, 10, 4, 0.9, 0.1];

export type Partner = {
  id: string;
  project: string;
  agent: AgentId;
  turns: number;
  fast: number;
  night: number;
  bonuses: Partial<Record<Reward, number>>;
};

export function stats(p: Partner) {
  const index = parseInt(p.id.slice(0, 8), 16) % species.length;
  const roll = parseInt(p.id.slice(8, 16), 16) % 1000;
  const rarity = [600, 850, 950, 990, 999].filter(min => roll >= min).length;
  const xp = p.turns * 10 + rewardKeys.reduce((n, k) => n + rewards[k].xp * (p.bonuses[k] ?? 0), 0);
  const stage = thresholds.filter(min => xp >= min).length - 1;
  const next = thresholds[stage + 1];
  const progress = next ? (xp - thresholds[stage]) / (next - thresholds[stage]) : 1;
  const traits: string[] = rewardKeys.filter(k => (p.bonuses[k] ?? 0) >= 3).map(k => rewards[k].trait);
  if (p.night >= 5) traits.push("Night owl");
  if (p.fast >= 5 && p.fast >= p.turns / 2) traits.push("Speedster");
  return { index, name: species[index], rarity, xp, stage, next, progress, traits, level: Math.floor(xp / 50) + 1 };
}
