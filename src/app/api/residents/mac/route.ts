import { macRequest } from "../../../../../scripts/resident-broker.mjs";
import { exchangeMac } from "../../../../../scripts/residents.mjs";

export const runtime = "nodejs";

export async function POST(request: Request) {
  return macRequest(request, exchangeMac);
}
