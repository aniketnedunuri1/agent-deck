import type { Action, Snapshot } from "../src/lib/residents";

export const dataDir: string;
export function snapshot(thread?: string, project?: string): Snapshot;
export function mutate(body: Action): string;
export function needsWorker(options?: { reserve?: boolean }): boolean;
export function exchangeWorker(body: unknown): unknown;
