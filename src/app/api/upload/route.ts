import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { guard } from "@/lib/server/guard";
import { IMAGE_TYPES, pruneUploads, UPLOAD_DIR } from "@/lib/server/uploads";

const MAX_BYTES = 20 * 1024 * 1024;

export async function POST(req: Request) {
  const denied = guard(req, { write: true });
  if (denied) return denied;
  const type = (req.headers.get("content-type") ?? "").split(";")[0].trim();
  const ext = IMAGE_TYPES[type];
  if (!ext) return Response.json({ ok: false, error: "Only PNG, JPEG, GIF and WebP images can be attached" }, { status: 415 });
  const buf = Buffer.from(await req.arrayBuffer());
  if (!buf.length || buf.length > MAX_BYTES) return Response.json({ ok: false, error: "Image must be under 20 MB" }, { status: 413 });
  await fs.mkdir(UPLOAD_DIR, { recursive: true });
  const file = path.join(UPLOAD_DIR, `${randomUUID()}.${ext}`);
  await fs.writeFile(file, buf);
  pruneUploads().catch(() => {});
  return Response.json({ ok: true, path: file });
}
