import { z } from "zod";
import { database } from "@/lib/mongodb";
import { authenticateBridgeRequest } from "@/lib/dispatch-bridge";
import { errorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function authorized(request) { return authenticateBridgeRequest(request); }

export async function GET(request) {
  if (!authorized(request)) return Response.json({ error: "Invalid Tally bridge token." }, { status: 401 });
  try {
    const bridgeId = new URL(request.url).searchParams.get("bridgeId") || "";
    if (!bridgeId || bridgeId.length > 200) return Response.json({ error: "Invalid bridge ID." }, { status: 400 });
    const requestedModes = new URL(request.url).searchParams.get('modes');
    const modes = requestedModes?.split(',').filter(mode => ['LIVE', 'BACKFILL', 'RECONCILIATION'].includes(mode));
    if (requestedModes !== null && !modes.length) return Response.json({ command: null });
    const db = await database();
    const command = await db.collection("dispatch_sync_commands").findOneAndUpdate(
      { bridgeId, ...(modes ? { mode: { $in: modes } } : {}), $or: [{ status: "QUEUED" }, { status: "CLAIMED", claimedAt: { $lt: new Date(Date.now() - 15 * 60_000) } }] },
      { $set: { status: "CLAIMED", claimedAt: new Date() } },
      { sort: { requestedAt: 1 }, returnDocument: "after" },
    );
    return Response.json({ command: command ? { commandId: command.commandId, mode: command.mode } : null }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return errorResponse(error); }
}

const completionSchema = z.object({ bridgeId: z.string().min(1).max(200), commandId: z.string().uuid(), status: z.enum(["COMPLETED", "FAILED"]), error: z.string().max(1000).optional() });
export async function POST(request) {
  if (!authorized(request)) return Response.json({ error: "Invalid Tally bridge token." }, { status: 401 });
  try {
    const input = completionSchema.parse(await request.json());
    const result = await (await database()).collection("dispatch_sync_commands").updateOne({ bridgeId: input.bridgeId, commandId: input.commandId, status: "CLAIMED" }, { $set: { status: input.status, error: input.error || "", completedAt: new Date() } });
    return Response.json({ updated: result.modifiedCount === 1 });
  } catch (error) { return errorResponse(error, 400); }
}
