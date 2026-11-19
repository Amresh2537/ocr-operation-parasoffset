import { database } from '@/lib/mongodb';
import { canAccessDispatch } from '@/lib/mode';
import { errorResponse } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request) {
  if (!(await canAccessDispatch())) return Response.json({ error: 'Dispatch access required.' }, { status: 403 });
  try {
    const db = await database({ ensureIndexes: false, interactive: true });
    const options = { maxTimeMS: 8000, signal: AbortSignal.any([request.signal, AbortSignal.timeout(15000)]) };
    const record = await db.collection('dispatch_reconciliation_imports').findOne({ status: 'REVIEW_READY', readbackVerified: true },
      { ...options, sort: { createdAt: -1 }, projection: { fileName: 1, summary: 1 } });
    if (!record) return Response.json({ import: null }, { headers: { 'Cache-Control': 'no-store' } });
    const { backup, details, ...summary } = record.summary;
    void backup; void details;
    const states = await db.collection('dispatch_lines').aggregate([
      { $match: { tallyRecoImportId: record._id, sourcePresent: true } }, { $group: { _id: '$processingState', count: { $sum: 1 } } },
    ], options).toArray();
    return Response.json({ import: { id: record._id, fileName: record.fileName, summary }, states: Object.fromEntries(states.map(item => [item._id, item.count])) },
      { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return errorResponse(error); }
}
