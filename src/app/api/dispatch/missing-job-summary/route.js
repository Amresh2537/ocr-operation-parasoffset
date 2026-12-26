import { z } from 'zod';
import { database } from '@/lib/mongodb';
import { canAccessDispatch } from '@/lib/mode';
import { errorResponse } from '@/lib/http';
import { scheduleMongoRead } from '@/lib/mongo-work.mjs';
import { dispatchListQuery } from '@/lib/dispatch-entry-list.mjs';
import { dispatchEntryPagePipeline } from '@/lib/dispatch-entry-page.mjs';
import { createMissingJobPdf, missingJobPdfLimit } from '@/lib/dispatch-missing-job-pdf.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;
const schema = z.object({ filters: z.string().max(2000000).default('') }).strict();
const projection = Object.fromEntries(['companyKey', 'voucherGuid', 'voucherTypeName', 'voucherNumber', 'voucherDate', 'partyName',
  'sourceLineIndex', 'lineIdentity', 'itemName', 'description', 'quantity', 'quantityText', 'unit', 'amount', 'rate',
  'jobReference', 'serialReference', 'challanNo', 'dispatchDocumentNumber', 'linkedDnNos', 'overrides', 'automaticMatch',
  'suggestedMatch', 'existingDispatch', 'proposedPayloads', 'processingState', 'flags', 'forceClosure', 'lastTechnicalError',
  'quantityRole', 'reviewHold', 'invoiceContext', 'detailedSalesImportId', 'tallySheetPendingReconciliation', 'tallySheetEvidence',
  'tallyJsonEvidence', 'tallyRecoEvidence', 'detailedJsonMapping', 'detailedJsonEvidence', 'erpOrderEvidence', 'linkedInvoiceMatch',
  'sourceFingerprint', 'sourceAlterId'].map(key => [key, 1]));

export async function POST(request) {
  let signal;
  try {
    if (!(await canAccessDispatch())) return Response.json({ error: 'Dispatch access required.' }, { status: 403 });
    let body;
    try { body = await request.json(); } catch { return Response.json({ error: 'Enter valid PDF summary filters.' }, { status: 400 }); }
    const input = schema.parse(body), params = new URLSearchParams(input.filters);
    // Scope cannot be broadened to a different workspace by changing a URL.
    params.set('missingJob', '1'); params.set('view', 'entries'); params.set('page', '1');
    params.delete('showSuccessful'); params.delete('posting');
    const { filter, sort } = dispatchListQuery(params);
    signal = AbortSignal.any([request.signal, AbortSignal.timeout(90000)]);
    const db = await database({ ensureIndexes: false, interactive: true });
    const rows = await scheduleMongoRead(() => db.collection('dispatch_lines').aggregate(
      dispatchEntryPagePipeline({ filter, sort, page: 1, pageSize: missingJobPdfLimit + 1, projection }),
      { maxTimeMS: 8000, signal, collation: { locale: 'en', numericOrdering: true } }).toArray(), { priority: 'export', signal });
    if (rows.length > missingJobPdfLimit) return Response.json({ error: 'More than 5,000 entries match. Select fewer clients or a shorter period to download a complete PDF.' }, { status: 422 });
    const generatedAt = new Date();
    const bytes = await createMissingJobPdf(rows, params, { generatedAt, signal });
    return new Response(bytes, { headers: { 'Content-Type': 'application/pdf', 'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="missing-jc-summary-${generatedAt.toISOString().slice(0, 10)}.pdf"` } });
  } catch (error) {
    if (signal?.aborted || error.code === 50 || error.name === 'MongoOperationTimeoutError') return Response.json({ error: 'PDF summary took too long or was cancelled. Select fewer clients or a shorter period and retry.' }, { status: 504 });
    return errorResponse(error, error.name === 'ZodError' ? 400 : 500);
  }
}
