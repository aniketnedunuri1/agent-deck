import { connectRepository } from "../../../../scripts/residents.mjs";
import { cloudAllowed } from "@/lib/server/cloud-access";
import { createProject } from "../../../../scripts/resident-cloud.mjs";

export async function POST(request: Request) {
  if (!cloudAllowed(request) || !process.env.DECK_PROJECTS_DIR) return Response.json({error:"Access denied"}, {status:403});
  const length = Number(request.headers.get("content-length"));
  if (!Number.isSafeInteger(length) || length < 1 || length > 68 * 1024 ** 2 || request.headers.has("transfer-encoding")) {
    return Response.json({error:"Choose a smaller folder."}, {status:413});
  }
  try {
    const { name, files, repository, consent } = await request.json();
    if (repository && (files !== undefined || consent !== true)) throw Error("Confirm repository storage separately.");
    const folder = repository ? connectRepository(name, repository) : createProject(name, files);
    return Response.json({folder}, {status:201});
  } catch (error) {
    return Response.json({error:error instanceof Error && !("code" in error) ? error.message : "Could not save this project."}, {status:400});
  }
}
