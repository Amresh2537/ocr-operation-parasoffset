import { database } from '@/lib/mongodb';
import { canAccessDispatch } from '@/lib/mode';
import { errorResponse } from '@/lib/http';
import { scheduleMongoRead } from '@/lib/mongo-work.mjs';
import { dispatchListQuery } from '@/lib/dispatch-entry-list.mjs';
import { automaticDispatchHistoryStages } from '@/lib/dispatch-automatic-posting.mjs';
import { dispatchRegisterCountsPipeline, dispatchRegisterAnalytics, dispatchRecordedFilter, dispatchRecordedAnalytics } from '@/lib/dispatch-register-analytics.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request) {
  if (!(await canAccessDispatch())) return Response.json({ error: 'Dispatch access required.' }, { status: 403 });
  try {
    const params = new URL(request.url).searchParams;
    const { filter } = dispatchListQuery(params);
    const recordedFilter = dispatchRecordedFilter(params);
    const historyStages = automaticDispatchHistoryStages(params);
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15000)]);
    const options = { maxTimeMS: 8000, signal, collation: { locale: 'en', numericOrdering: true } };
    const db = await database({ ensureIndexes: false, interactive: true });
    const [counts, recorded] = await Promise.all([
      () => db.collection('dispatch_lines').aggregate(dispatchRegisterCountsPipeline(filter, historyStages), options).toArray(),
      () => db.collection('dispatch_lines').aggregate([{ $match: recordedFilter }, ...historyStages, { $group: { _id: '$processingState', count: { $sum: 1 } } }], options).toArray(),
    ].map(work => scheduleMongoRead(work, { priority: 'interactive', signal })));
    return Response.json({ analytics: dispatchRegisterAnalytics(counts), recorded: dispatchRecordedAnalytics(recorded) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return errorResponse(error); }
}
