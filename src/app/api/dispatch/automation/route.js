import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { database } from '@/lib/mongodb';
import { canAccessDispatch } from '@/lib/mode';
import { erpSession, isErpAdminSession } from '@/lib/erp';
import { companyKey } from '@/lib/dispatch-bridge';
import { dispatchWritesEnabled } from '@/lib/dispatch-erp-client';
import { receivedAutomationId, receivedAutomationPolicy } from '@/lib/dispatch-automation-policy.mjs';
import { receivedPushSnapshot } from '@/lib/dispatch-received-push';
import { scheduleReceivedProcessing } from '@/lib/dispatch-hosted-worker';
import { errorResponse } from '@/lib/http';
import { dispatchWorkerHealth } from '@/lib/dispatch-worker-health.mjs';

export const runtime = 'nodejs';
export const maxDuration = 300;

async function adminSession() {
  if (!(await canAccessDispatch())) return null;
  const session = await erpSession();
  return session && await isErpAdminSession(session) ? session : null;
}

export async function GET(request) {
  try {
    if (!(await adminSession())) return Response.json({ error: 'Dispatch administrator access required.' }, { status: 403 });
    const signal = AbortSignal.any([...(request?.signal ? [request.signal] : []), AbortSignal.timeout(15000)]);
    const readOptions = { maxTimeMS: 8000, signal };
    const db = await database({ ensureIndexes: false, interactive: true });
    const [policy, worker] = await Promise.all([
      receivedAutomationPolicy(db, readOptions),
      db.collection('dispatch_settings').findOne({ _id: 'automatic-worker' }, { ...readOptions, projection: { heartbeatAt: 1, lastCompletedAt: 1, status: 1, companyKey: 1, lastError: 1, startedAt: 1, intervalMs: 1 } }),
    ]);
    const company = companyKey(process.env.TALLY_COMPANY_NAME);
    const lanes = ['CURRENT', 'HISTORY'];
    // The dashboard polls this endpoint frequently. Compute the two queue
    // summary fields in Mongo instead of transferring every source fingerprint.
    const projection = { runId: 1, status: 1, cursor: 1, totals: 1, startedAt: 1, updatedAt: 1, lastResult: 1,
      'actor.userId': 1, queueLength: { $size: { $ifNull: ['$queue', []] } },
      nextType: { $arrayElemAt: ['$queue.voucherTypeName', '$cursor'] } };
    const runs = company ? await Promise.all(lanes.map(lane => db.collection('dispatch_push_runs').findOne(
      { _id: `automatic-received:${company}:${lane}` }, { ...readOptions, projection },
    ))) : [];
    return Response.json({ enabled: Boolean(policy?.enabled && policy.companyKey === company),
      writesEnabled: dispatchWritesEnabled(), companyConfigured: Boolean(company),
      sourceReviewAuthorized: Boolean(policy?.sourceReviewAuthorized), worker: dispatchWorkerHealth(worker, company),
      runs: Object.fromEntries(lanes.map((lane, index) => [lane, receivedPushSnapshot(runs[index])])) },
    { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return errorResponse(error); }
}

const schema = z.object({ enabled: z.boolean() }).strict();
export async function POST(request) {
  const session = await adminSession();
  if (!session) return Response.json({ error: 'Dispatch administrator access required.' }, { status: 403 });
  try {
    const { enabled } = schema.parse(await request.json());
    const company = companyKey(process.env.TALLY_COMPANY_NAME);
    if (enabled && (!company || !dispatchWritesEnabled())) {
      return Response.json({ error: 'Configure TALLY_COMPANY_NAME and DISPATCH_WRITE_ENABLED=true on this server before enabling automatic clean writes.' }, { status: 503 });
    }
    const db = await database();
    await db.collection('dispatch_settings').updateOne({ _id: receivedAutomationId }, {
      $set: { enabled, sourceReviewAuthorized: enabled, companyKey: company, generation: randomUUID(), enabledBy: String(session.user.userId), updatedAt: new Date() },
      $inc: { version: 1 },
    }, { upsert: true });
    if (enabled) scheduleReceivedProcessing(db);
    return Response.json({ enabled }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return errorResponse(error, 400); }
}
