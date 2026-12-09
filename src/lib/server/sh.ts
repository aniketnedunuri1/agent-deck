import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";

export function run(cmd: string, args: string[], opts: { input?: string; timeout?: number } = {}) {
  return new Promise<string>((resolve) => {
    const child = execFile(
      cmd,
      args,
      { maxBuffer: 32 * 1024 * 1024, timeout: opts.timeout ?? 8000 },
      (_err, stdout) => resolve(stdout?.toString() ?? ""),
    );
    if (opts.input !== undefined) {
      child.stdin?.end(opts.input);
    }
  });
}

/** Run AppleScript, passing values through argv so nothing needs escaping. */
export function osascript(script: string, args: string[] = [], timeout = 8000) {
  return new Promise<{ ok: boolean; out: string; err: string }>((resolve) => {
    const child = execFile("/usr/bin/osascript", ["-", ...args], { timeout }, (err, stdout, stderr) =>
      resolve({ ok: !err, out: stdout?.toString().trim() ?? "", err: stderr?.toString().trim() ?? "" }),
    );
    child.stdin?.end(script);
  });
}

/** Read up to `bytes` from the start of a file. */
export async function readHead(path: string, bytes: number) {
  const fh = await fs.open(path, "r");
  try {
    const buf = Buffer.alloc(bytes);
    const { bytesRead } = await fh.read(buf, 0, bytes, 0);
    return buf.subarray(0, bytesRead).toString("utf8");
  } finally {
    await fh.close();
  }
}

/** Read the last `bytes` of a file, dropping the first (likely partial) line. */
export async function readTail(path: string, bytes: number) {
  const fh = await fs.open(path, "r");
  try {
    const { size } = await fh.stat();
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    await fh.read(buf, 0, buf.length, start);
    let s = buf.toString("utf8");
    if (start > 0) s = s.slice(s.indexOf("\n") + 1);
    return s;
  } finally {
    await fh.close();
  }
}

export function jsonLines(text: string): any[] {
  const out: any[] = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      /* partial line */
    }
  }
  return out;
}

export async function exists(p: string) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}
