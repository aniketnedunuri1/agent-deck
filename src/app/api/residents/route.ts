import { cloudAllowed } from "@/lib/server/cloud-access";
import { guard } from "@/lib/server/guard";
import { wakeResidents } from "@/lib/server/resident-worker";
import { checkPull, dashboard, ControlConflict, currentLocation, listSessions, mutate, snapshot, taskOptions } from "../../../../scripts/residents.mjs";

export const runtime = "nodejs";

function allowed(request: Request) {
  if (process.env.DECK_WORKSPACE) return cloudAllowed(request);
  const origin = request.headers.get("origin");
  return !guard(request, { write: true }) &&
    (!origin || origin === "http://" + request.headers.get("host"));
}

function reply(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

export async function GET(request: Request) {
  if (!allowed(request)) return reply({ error: "Access denied" }, 403);
  const params = new URL(request.url).searchParams;
  const view = params.get("view");
  if (view === "skills" || view === "pr-preview") {
    try {
      return reply(taskOptions(view, params.get("thread") || "", params.get("project") || "", params.get("taskId") || ""));
    } catch (error) {
      return reply({ error: error instanceof Error ? error.message : "Task unavailable" }, 409);
    }
  }
  try {
    if (view === "location") return reply(currentLocation(params.get("thread") || "", params.get("project") || "", params.get("taskId") || ""));
    if (view === "dashboard" && process.env.DECK_PROJECTS_DIR) return reply(dashboard());
    if (view === "sessions") return reply(listSessions());
    const state = snapshot(params.get("thread") || undefined, params.get("project") || undefined, request.headers.get("x-deck-controller"));
    if (!state.online) await wakeResidents();
    return reply(state);
  } catch (error) {
    console.error("Cannot load persistent agents", error);
    return reply({ error: "Check the agent database and worker installation." }, 503);
  }
}

export async function POST(request: Request) {
  if (!allowed(request)) return reply({ error: "Access denied" }, 403);
  let id: string;
  try {
    const command = await request.json();
    if (command?.action === "checkPull") return reply(await checkPull(command));
    // Reject old tabs that cannot confirm which runtime the operator saw.
    if ((command?.action === "send" && !Array.isArray(command.expectedRoutes)) ||
        (["send", "retry"].includes(command?.action) && !command.permissions) ||
        ((command?.action === "edit" || command?.action === "addProject") && !command.expectedRoute?.permissions)) {
      return reply({ error: "Reload Agent Deck and review the provider and permissions before continuing." }, 409);
    }
    id = mutate({ ...command, controller: request.headers.get("x-deck-controller") });
    if (command.action === "renewControl") return reply({ id });
  } catch (error) {
    return reply({ error: error instanceof Error ? error.message : "Invalid request" }, error instanceof ControlConflict ? 409 : 400);
  }
  // The action has committed. Do not make the caller resubmit it on a
  // transient startup failure. The next authenticated poll retries startup.
  await wakeResidents().catch(error => console.error("Cannot launch agent worker", error));
  return reply({ id });
}
