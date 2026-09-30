import { authenticateBridgeRequest } from "@/lib/dispatch-bridge";
import { database } from "@/lib/mongodb";
import { runDispatchMaintenance } from "@/lib/dispatch-processing";
import { errorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(request) {
  if (!authenticateBridgeRequest(request)) return Response.json({ error: "Invalid Tally bridge token." }, { status: 401 });
  try {
    const mode = new URL(request.url).searchParams.get("mode");
    const result = await runDispatchMaintenance(await database(), { limit: 25, allowPost: mode !== "RECONCILIATION" });
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return errorResponse(error); }
}
