import "server-only";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

/** Images dropped into the composer live here; agents read them by path. No spaces, so pasted paths stay intact. */
export const UPLOAD_DIR = path.join(os.homedir(), "Library", "Caches", "agent-deck", "uploads");

export const IMAGE_TYPES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

export async function isUpload(p: string) {
  const resolved = path.resolve(p);
  if (path.dirname(resolved) !== UPLOAD_DIR) return false;
  return !!(await fs.stat(resolved).catch(() => null))?.isFile();
}

/** Drop uploads older than a week. */
export async function pruneUploads() {
  const cutoff = Date.now() - 7 * 86400_000;
  for (const f of await fs.readdir(UPLOAD_DIR).catch(() => [] as string[])) {
    const p = path.join(UPLOAD_DIR, f);
    const st = await fs.stat(p).catch(() => null);
    if (st && st.mtimeMs < cutoff) await fs.rm(p, { force: true });
  }
}
