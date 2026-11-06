import { scheduleMongoRead } from '@/lib/mongo-work.mjs';
import { database } from '@/lib/mongodb';
import { canAccessDispatch } from '@/lib/mode';
import { errorResponse } from '@/lib/http';
import { dispatchListQuery } from '@/lib/dispatch-entry-list.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request) {
  if (!(await canAccessDispatch())) return Response.json({ error: 'Dispatch access required.' }, { status: 403 });
  try {
    const { filter, sort, page, pageSize } = dispatchListQuery(new URL(request.url).searchParams);
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15000)]);
    const readOptions = { maxTimeMS: 8000, signal };
    const db = await database({ ensureIndexes: false, interactive: true });
    const projection = Object.fromEntries(['companyKey', 'voucherGuid', 'voucherTypeName', 'voucherNumber', 'voucherDate', 'partyName', 'lineIdentity', 'sourceLineIndex', 'itemName', 'description', 'quantity', 'quantityText', 'unit', 'rate', 'amount', 'poNumber', 'jobReference', 'lotReference', 'serialReference', 'challanNo', 'linkedDnNos', 'processingState', 'sourcePresent', 'sourceAlterId', 'updatedAt', 'version', 'flags', 'ruleResult', 'candidateOrders', 'suggestedMatch', 'automaticMatch', 'evaluatedAt', 'overrides', 'reportOnly', 'syncMode', 'lastTechnicalError', 'proposedPayloads', 'existingDispatch', 'erpTransactions', 'verifiedAt', 'erpTransactionId'].map(field => [field, 1]));
    const [rows, counts] = await Promise.all([
      () => db.collection('dispatch_lines').find(filter, { ...readOptions, projection }).collation({ locale: 'en', numericOrdering: true }).sort(sort).skip((page - 1) * pageSize).limit(pageSize).toArray(),
      () => db.collection('dispatch_lines').aggregate([{ $match: filter }, { $group: { _id: '$processingState', count: { $sum: 1 } } }], readOptions).toArray(),
    ].map(work => scheduleMongoRead(work, { priority: 'interactive', signal })));
    const total = counts.reduce((sum, item) => sum + item.count, 0);
    return Response.json({ rows: rows.map(({ _id, ...row }) => ({ id: String(_id), ...row })), total, page, pageSize, pages: Math.max(1, Math.ceil(total / pageSize)), states: Object.fromEntries(counts.map(item => [item._id, item.count])) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return errorResponse(error); }
}
