import { scheduleMongoRead } from '@/lib/mongo-work.mjs';
import { database } from '@/lib/mongodb';
import { canAccessDispatch } from '@/lib/mode';
import { erpSession, isErpAdminSession } from '@/lib/erp';
import { errorResponse } from '@/lib/http';
import { fetchHistoryQuery } from '@/lib/dispatch-fetch-history.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const serialize = row => row ? Object.fromEntries(Object.entries(row).map(([key, value]) => key === '_id' ? ['id', String(value)] : [key, value])) : null;

export async function GET(request) {
  if (!(await canAccessDispatch()) || !(await isErpAdminSession(await erpSession()))) return Response.json({ error: 'Dispatch administrator access required.' }, { status: 403 });
  try {
    const { page, pageSize, view, scope, filter } = fetchHistoryQuery(new URL(request.url).searchParams);
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15000)]);
    const readOptions = { maxTimeMS: 8000, signal };
    const db = await database({ ensureIndexes: false, interactive: true });
    const collection = view === 'items' ? 'dispatch_audit' : 'dispatch_sync_runs';
    const runProjection = { syncId: 1, bridgeId: 1, company: 1, status: 1, syncMode: 1, reportOnly: 1, startedAt: 1, completedAt: 1, evaluationCompletedAt: 1, documentsRecorded: 1, linesRecorded: 1, staleDocuments: 1, alreadyKnownDocuments: 1, error: 1 };
    const itemProjection = { syncId: 1, bridgeId: 1, lineId: 1, sourceDoc: 1, docType: 1, docNo: 1, date: 1, client: 1, lineItemRef: 1, timestamp: 1, outcome: 1,
      'extractedFields.itemName': 1, 'extractedFields.description': 1, 'extractedFields.quantity': 1, 'extractedFields.quantityText': 1, 'extractedFields.unit': 1, 'extractedFields.jobReference': 1, 'extractedFields.challanNo': 1, 'extractedFields.voucherChallanNo': 1 };
    const [connections, latestCheck, latestDocument, rows, total, commands] = await Promise.all([
      () => db.collection('dispatch_settings').find({ _id: /^tally:/ }, { ...readOptions, projection: { bridgeId: 1, company: 1, bridgeHealth: 1, lastAttemptAt: 1, lastSuccessfulSyncAt: 1, lastBridgeError: 1, updatedAt: 1 } }).sort({ updatedAt: -1 }).limit(50).toArray(),
      () => db.collection('dispatch_sync_runs').findOne({ ...scope, status: { $in: ['RECORDED', 'EVALUATED'] } }, { ...readOptions, projection: runProjection, sort: { startedAt: -1 } }),
      () => db.collection('dispatch_documents').findOne(scope, { ...readOptions, projection: { bridgeId: 1, voucherNumber: 1, voucherTypeName: 1, partyName: 1, voucherDate: 1, sourceUpdatedAt: 1 }, sort: { sourceUpdatedAt: -1, _id: -1 } }),
      () => db.collection(collection).find(filter, { ...readOptions, projection: view === 'items' ? itemProjection : runProjection }).sort(view === 'items' ? { date: -1, docNo: 1, timestamp: -1, _id: -1 } : { startedAt: -1, _id: -1 }).skip((page - 1) * pageSize).limit(pageSize).toArray(),
      () => db.collection(collection).countDocuments(filter, readOptions),
      () => db.collection('dispatch_sync_commands').find(scope, { ...readOptions, projection: { commandId: 1, bridgeId: 1, status: 1, mode: 1, requestedAt: 1, completedAt: 1, error: 1 } }).sort({ requestedAt: -1 }).limit(5).toArray(),
    ].map(work => scheduleMongoRead(work, { priority: 'interactive', signal })));
    return Response.json({ checkedAt: new Date(), connections: connections.map(serialize), latestCheck: serialize(latestCheck), latestDocument: serialize(latestDocument), rows: rows.map(serialize), total, page, pages: Math.max(1, Math.ceil(total / pageSize)), commands: commands.map(serialize) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return errorResponse(error); }
}
