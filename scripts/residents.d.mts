import type { Action, Snapshot, SessionSummary } from "../src/lib/residents";

export const dataDir: string;
export class ControlConflict extends Error {}
export function currentLocation(thread: string, project: string, taskId: string): unknown;
export function checkPull(body: {thread: string; project: string; taskId: string; repo: string; branch: string}): Promise<unknown>;
export function taskOptions(view: string, thread: string, project: string, taskId: string): unknown;
export function rewardCompanion(body: unknown): void;
export function dashboard(): unknown;
export function listSessions(): SessionSummary[];
export function snapshot(thread?: string, project?: string, controller?: string | null): Snapshot;
export function mutate(body: Action): string;
export function needsWorker(options?: { reserve?: boolean }): boolean;
export function exchangeWorker(body: unknown): unknown;
export function exchangeMac(body: unknown, token: string): unknown;
export function connectRepository(name: string, selection: unknown): string;
