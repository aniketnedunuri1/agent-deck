import "server-only";
import { scanSessions } from "./agents";
import type { ScanResult } from "../types";

let last: { at: number; days: number; result: ScanResult } | undefined;
let inflight: Promise<ScanResult> | undefined;

export async function getScan(days = 2, maxAgeMs = 1000): Promise<ScanResult> {
  if (last && last.days === days && Date.now() - last.at < maxAgeMs) return last.result;
  if (!inflight) {
    inflight = scanSessions({ days })
      .then((result) => {
        last = { at: Date.now(), days, result };
        return result;
      })
      .finally(() => (inflight = undefined));
  }
  return inflight;
}

export function invalidateScan() {
  last = undefined;
}

export async function findSession(key: string) {
  let s = (await getScan(last?.days ?? 2, 5000)).sessions.find((x) => x.key === key);
  if (!s) s = (await getScan(30, 0)).sessions.find((x) => x.key === key);
  return s;
}
