import { randomUUID } from "node:crypto";
import { z } from "zod";
import { database } from "@/lib/mongodb";
import { canAccessDispatch } from "@/lib/mode";
import { errorResponse } from "@/lib/http";

export const runtime = "nodejs";
const schema = z.object({ mode: z.enum(["LIVE", "BACKFILL", "RECONCILIATION"]), bridgeId: z.string().min(1).max(200) });

export async function POST(request) {
  if (!(await canAccessDispatch())) return Response.json({ error: "Dispatch administrator access required." }, { status: 403 });
  try {
    const { mode, bridgeId } = schema.parse(await request.json());
    const db = await database();
    const bridge = await db.collection("dispatch_settings").findOne({ _id: /^tally:/, bridgeId });
    if (!bridge) return Response.json({ error: "This Tally bridge has not connected yet." }, { status: 404 });
    const existing = await db.collection("dispatch_sync_commands").findOne({ bridgeId, mode: mode === "LIVE" ? "LIVE" : { $in: ["BACKFILL", "RECONCILIATION"] }, status: { $in: ["QUEUED", "CLAIMED"] }, requestedAt: { $gt: new Date(Date.now() - 15 * 60_000) } });
    if (existing) return Response.json({ commandId: existing.commandId, status: existing.status, message: "A sync is already queued or running." });
    const commandId = randomUUID();
    await db.collection("dispatch_sync_commands").insertOne({ commandId, bridgeId, companyKey: bridge.companyKey, mode, status: "QUEUED", requestedAt: new Date() });
    return Response.json({ commandId, status: "QUEUED" }, { status: 202 });
  } catch (error) { return errorResponse(error, 400); }
}
