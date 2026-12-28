import { z } from 'zod';
import { database } from '@/lib/mongodb';
import { canAccessDispatch } from '@/lib/mode';
import { errorResponse } from '@/lib/http';
import { scheduleMongoRead } from '@/lib/mongo-work.mjs';
import { dispatchListQuery } from '@/lib/dispatch-entry-list.mjs';
import { dispatchEntryPagePipeline } from '@/lib/dispatch-entry-page.mjs';
import { automaticDispatchHistoryStages } from '@/lib/dispatch-automatic-posting.mjs';
import { dispatchExportLimit, dispatchEntriesCsv, withDocumentQuantities } from '@/lib/dispatch-entry-export.mjs';
import { createDispatchEntriesPdf } from '@/lib/dispatch-missing-job-pdf.mjs';
import { dispatchExportFilename } from '@/lib/dispatch-financial-year.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;
const schema = z.object({ filters: z.string().max(2000000).default(''), format: z.enum(['pdf', 'csv']) }).strict();
const projection = Object.fromEntries(['companyKey', 'voucherGuid', 'voucherTypeName', 'voucherNumber', 'voucherDate', 'partyName',
  'sourceLineIndex', 'lineIdentity', 'itemName', 'description', 'quantity', 'quantityText', 'unit', 'amount', 'sourcePresent',
  'overrides', 'sourceAlterId', 'sourceFingerprint', 'jobReference', 'serialReference'].map(key => [key, 1]));

export async function POST(request) {
  let signal;
  try {
    if (!(await canAccessDispatch())) return Response.json({ error: 'Dispatch access required.' }, { status: 403 });
    let body;
    try { body = await request.json(); } catch { return Response.json({ error: 'Enter valid export filters.' }, { status: 400 }); }
    const input = schema.parse(body), params = new URLSearchParams(input.filters);
    params.set('view', 'entries'); params.set('page', '1');
    const { filter, sort } = dispatchListQuery(params), limit = dispatchExportLimit[input.format];
    signal = AbortSignal.any([request.signal, AbortSignal.timeout(90000)]);
    const db = await database({ ensureIndexes: false, interactive: true });
    const readOptions = { maxTimeMS: 8000, signal };
    const read = (pipeline, collation) => scheduleMongoRead(() => db.collection('dispatch_lines').aggregate(pipeline,
      { ...readOptions, collation }).toArray(), { priority: 'export', signal });
    let rows = await read(dispatchEntryPagePipeline({ filter, sort, page: 1, pageSize: limit + 1, projection,
      historyStages: automaticDispatchHistoryStages(params) }), { locale: 'en', numericOrdering: true });
    if (rows.length > limit) return Response.json({ error: `More than ${limit.toLocaleString('en-IN')} entries match. Select fewer clients or a shorter period for a complete ${input.format.toUpperCase()} export.` }, { status: 422 });
    rows = await withDocumentQuantities(rows, pipeline => read(pipeline, { locale: 'simple' }), { signal });
    const generatedAt = new Date();
    const content = input.format === 'csv' ? dispatchEntriesCsv(rows) : await createDispatchEntriesPdf(rows, params, { generatedAt, signal });
    return new Response(content, { headers: { 'Content-Type': input.format === 'csv' ? 'text/csv; charset=utf-8' : 'application/pdf',
      'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="${dispatchExportFilename(params, input.format, generatedAt)}"` } });
  } catch (error) {
    if (signal?.aborted || error.code === 50 || error.name === 'MongoOperationTimeoutError') return Response.json({ error: 'Export took too long or was cancelled. Select fewer clients or a shorter period and retry.' }, { status: 504 });
    return errorResponse(error, error.name === 'ZodError' ? 400 : 500);
  }
}
