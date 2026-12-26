import { workerRequest } from "../../../../../scripts/resident-broker.mjs";
import { exchangeWorker } from "../../../../../scripts/residents.mjs";

export const runtime = "nodejs";

export async function POST(request: Request) {
  return workerRequest(request, exchangeWorker);
}
