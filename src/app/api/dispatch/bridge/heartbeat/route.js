import { authenticateBridgeRequest, bridgeHeartbeatSchema, companyKey } from "@/lib/dispatch-bridge";
import { sendDispatchAlert } from "@/lib/dispatch-alerts";
import { database } from "@/lib/mongodb";
import { errorResponse } from "@/lib/http";

export const runtime = "nodejs";

export async function POST(request) {
  if (!authenticateBridgeRequest(request)) return Response.json({ error: "Invalid Tally bridge token." }, { status: 401 });
  try {
    const heartbeat = bridgeHeartbeatSchema.parse(await request.json());
    const db = await database();
    const key = companyKey(heartbeat.company);
    const settingId = `tally:${heartbeat.bridgeId}:${key}`;
    const now = new Date();
    await Promise.all([
      db.collection("dispatch_settings").updateOne({ _id: settingId }, { $set: {
        bridgeId: heartbeat.bridgeId,
        company: heartbeat.company,
        companyKey: key,
        bridgeHealth: heartbeat.status,
        lastAttemptAt: new Date(heartbeat.attemptedAt),
        ...(heartbeat.successfulAt ? { lastSuccessfulSyncAt: new Date(heartbeat.successfulAt) } : {}),
        lastBridgeError: heartbeat.error,
        consecutiveFailures: heartbeat.consecutiveFailures,
        localWatermark: heartbeat.watermark,
        updatedAt: now,
      }, $setOnInsert: { createdAt: now } }, { upsert: true }),
      db.collection("dispatch_bridge_heartbeats").insertOne({ ...heartbeat, companyKey: key, receivedAt: now }),
    ]);
    const alertThreshold = Math.max(1, Number(process.env.DISPATCH_ALERT_FAILURE_THRESHOLD) || 3);
    let alert = null;
    if (heartbeat.status === "FAILED" && heartbeat.consecutiveFailures >= alertThreshold) {
      alert = await sendDispatchAlert(db, {
        key: `bridge-failure:${settingId}`,
        title: "Repeated Tally sync failure",
        message: `${heartbeat.company} has failed ${heartbeat.consecutiveFailures} consecutive sync attempts: ${heartbeat.error || "Unknown error"}`,
        details: heartbeat,
      });
    }
    return Response.json({ received: true, alert });
  } catch (error) { return errorResponse(error, 400); }
}
