import { database } from '@/lib/mongodb';
import { canAccessDispatch } from '@/lib/mode';
import { errorResponse } from '@/lib/http';
import { scheduleMongoRead } from '@/lib/mongo-work.mjs';
import { dispatchProgressFrom, dispatchProgressSummary } from '@/lib/dispatch-progress.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request) {
  try {
    if (!(await canAccessDispatch())) return Response.json({ error: 'Dispatch access required.' }, { status: 403 });
    const checkedAt = new Date().toISOString();
    const to = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const scope = { voucherDate: { $gte: dispatchProgressFrom, $lte: to } };
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15000)]);
    const readOptions = { maxTimeMS: 8000, signal };
    const db = await database({ ensureIndexes: false, interactive: true });
    const [documentGroups, stateGroups, latestDocument, latestRun] = await Promise.all([
      () => db.collection('dispatch_documents').aggregate([
        { $match: scope },
        { $group: { _id: '$voucherTypeName', count: { $sum: 1 }, firstDate: { $min: '$voucherDate' }, lastDate: { $max: '$voucherDate' } } },
      ], readOptions).toArray(),
      () => db.collection('dispatch_lines').aggregate([
        { $match: { ...scope, sourcePresent: true, quantityRole: { $ne: 'charge_only' } } },
        { $group: { _id: '$processingState', count: { $sum: 1 }, reportOnlyCount: { $sum: { $cond: [{ $eq: ['$reportOnly', true] }, 1, 0] } } } },
      ], readOptions).toArray(),
      () => db.collection('dispatch_documents').findOne(scope, { ...readOptions, projection: { _id: 0, sourceUpdatedAt: 1 }, sort: { sourceUpdatedAt: -1 } }),
      () => db.collection('dispatch_sync_runs').findOne({}, { ...readOptions, projection: { _id: 0, status: 1, startedAt: 1, completedAt: 1, reportOnly: 1 }, sort: { startedAt: -1 } }),
    ].map(work => scheduleMongoRead(work, { priority: 'interactive', signal })));
    return Response.json({
      from: dispatchProgressFrom, to, checkedAt,
      ...dispatchProgressSummary(documentGroups, stateGroups),
      sync: { ...latestRun, lastReceiptAt: latestDocument?.sourceUpdatedAt || null },
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return errorResponse(error); }
}
