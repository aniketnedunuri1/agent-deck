import type { Action, Snapshot, SessionSummary } from "../src/lib/residents";

export const dataDir: string;
export class ControlConflict extends Error {}
export function taskOptions(view: string, thread: string, project: string, taskId: string): unknown;
export function listSessions(): SessionSummary[];
export function snapshot(thread?: string, project?: string, controller?: string | null): Snapshot;
export function mutate(body: Action): string;
export function needsWorker(options?: { reserve?: boolean }): boolean;
export function exchangeWorker(body: unknown): unknown;
