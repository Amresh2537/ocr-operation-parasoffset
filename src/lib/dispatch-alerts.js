import "server-only";

export async function sendDispatchAlert(db, { key, title, message, severity = "error", details = {} }) {
  const webhook = String(process.env.DISPATCH_ALERT_WEBHOOK_URL || "").trim();
  if (!webhook) return { sent: false, reason: "DISPATCH_ALERT_WEBHOOK_URL is not configured." };
  const cooldownMinutes = Math.max(5, Number(process.env.DISPATCH_ALERT_COOLDOWN_MINUTES) || 60);
  const settingId = `alert:${String(key).slice(0, 300)}`;
  const now = new Date();
  const threshold = new Date(now.getTime() - cooldownMinutes * 60_000);
  const claimed = await db.collection("dispatch_settings").findOneAndUpdate(
    { _id: settingId, $or: [{ lastSentAt: { $lt: threshold } }, { lastSentAt: { $exists: false } }] },
    { $set: { lastSentAt: now, title: String(title).slice(0, 300), updatedAt: now }, $setOnInsert: { createdAt: now } },
    { upsert: true, returnDocument: "after" },
  ).catch((error) => {
    if (error?.code === 11000) return null;
    throw error;
  });
  if (!claimed) return { sent: false, reason: "Alert is inside its cooldown window." };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(webhook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ application: "Paras Dispatch Reconciliation", severity, title, message, details, occurredAt: now.toISOString() }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`Alert webhook returned HTTP ${response.status}.`);
    await db.collection("dispatch_settings").updateOne({ _id: settingId }, { $set: { lastDeliveryStatus: "SENT", lastDeliveryAt: new Date() } });
    return { sent: true };
  } catch (error) {
    await db.collection("dispatch_settings").updateOne({ _id: settingId }, { $set: { lastDeliveryStatus: "FAILED", lastDeliveryError: String(error.message || error).slice(0, 1000) } });
    return { sent: false, reason: String(error.message || error) };
  } finally { clearTimeout(timeout); }
}

export async function alertOnStaleBridges(db) {
  const staleMinutes = Math.max(15, Number(process.env.DISPATCH_STALE_BRIDGE_MINUTES) || 45);
  const threshold = new Date(Date.now() - staleMinutes * 60_000);
  const stale = await db.collection("dispatch_settings").find({ _id: /^tally:/, $or: [{ lastAttemptAt: { $lt: threshold } }, { lastAttemptAt: { $exists: false } }] }).limit(50).toArray();
  const results = [];
  for (const bridge of stale) {
    results.push(await sendDispatchAlert(db, {
      key: `stale:${bridge._id}`,
      title: "Tally bridge has stopped reporting",
      message: `${bridge.company || bridge.bridgeId || "Tally bridge"} has not reported a sync attempt within ${staleMinutes} minutes.`,
      details: { bridgeId: bridge.bridgeId, company: bridge.company, lastAttemptAt: bridge.lastAttemptAt, lastSuccessfulSyncAt: bridge.lastSuccessfulSyncAt },
    }));
  }
  return results;
}
