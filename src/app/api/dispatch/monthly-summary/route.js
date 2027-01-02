import { database } from '@/lib/mongodb';
import { canAccessDispatch } from '@/lib/mode';
import { scheduleMongoRead } from '@/lib/mongo-work.mjs';
import { monthlySummaryDocumentFilter, monthlySummaryDocumentProjection } from '@/lib/monthly-invoice-value.mjs';
import { monthlySummaryInput, monthlySummaryFilter, monthlySummaryProjection, monthlySummaryLimit, buildMonthlySummary } from '@/lib/dispatch-monthly-summary.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 90;
const json = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET(request) {
  if (!await canAccessDispatch()) return json({ error: 'Dispatch access required.' }, 403);
  let range;
  try { range = monthlySummaryInput(new URL(request.url).searchParams); }
  catch (error) { return json({ error: error.message }, 400); }
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(60000)]);
  try {
    const db = await database({ ensureIndexes: false, interactive: true });
    const rows = await scheduleMongoRead(() => db.collection('dispatch_lines').find(monthlySummaryFilter(range),
      { projection: monthlySummaryProjection, maxTimeMS: 20000, signal }).limit(monthlySummaryLimit + 1).toArray(), { priority: 'export', signal });
    if (rows.length > monthlySummaryLimit) return json({ error: 'More than 50,000 item lines match. Choose a shorter period to generate a complete summary.' }, 422);
    const documentFilter = monthlySummaryDocumentFilter(rows);
    const headers = documentFilter ? await scheduleMongoRead(() => db.collection('dispatch_documents').find(documentFilter,
      { projection: monthlySummaryDocumentProjection, maxTimeMS: 20000, signal }).limit(monthlySummaryLimit + 1).toArray(), { priority: 'export', signal }) : [];
    if (headers.length > monthlySummaryLimit) return json({ error: 'Too many invoice headers. Choose a shorter period.' }, 422);
    const report = buildMonthlySummary(rows, range, headers);
    return json({ ...report, generatedAt: new Date().toISOString(), source: 'imported_documents' });
  } catch (error) {
    const timeout = signal.aborted || error.code === 50 || error.name === 'MongoOperationTimeoutError';
    console.error(JSON.stringify({ event: 'monthly_summary_error', name: error.name, code: error.code }));
    return json({ error: timeout ? 'Report took too long. Choose a shorter date range and retry.' : 'Report is temporarily unavailable. Please retry.' }, timeout ? 504 : 503);
  }
}
