import { database } from '@/lib/mongodb';
import { canAccessDispatch } from '@/lib/mode';
import { errorResponse } from '@/lib/http';
import { scheduleMongoRead } from '@/lib/mongo-work.mjs';
import { missingReportInput, missingReportFilter, missingReportProjection, missingReportLimit, buildMissingReport, missingReportCsv } from '@/lib/dispatch-missing-report.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// POST carries large client selections; this endpoint only reads stored evidence.
export async function POST(request) {
  if (!(await canAccessDispatch())) return Response.json({ error: 'Dispatch access required.' }, { status: 403 });
  try {
    let input;
    try { input = await request.json(); } catch { return Response.json({ error: 'Enter valid report filters.' }, { status: 400 }); }
    const options = missingReportInput(input);
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(30000)]);
    const db = await database({ ensureIndexes: false, interactive: true });
    const rows = await scheduleMongoRead(() => db.collection('dispatch_lines').find(missingReportFilter(options),
      { projection: missingReportProjection, maxTimeMS: 20000, signal }).limit(missingReportLimit + 1).toArray(), { priority: 'interactive', signal });
    if (rows.length > missingReportLimit) return Response.json({ error: 'This period contains more than 50,000 item lines. Select fewer clients or a shorter period to download a complete report.' }, { status: 422 });
    const documents = buildMissingReport(rows, options);
    const generatedAt = new Date().toISOString();
    const note = 'Based on imported source records and the latest saved ERP checks. Unchecked or uncertain entries appear as Check required. A zero result does not confirm complete source coverage.';
    if (options.download) return new Response(missingReportCsv(documents, options.details), { headers: {
      'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="missing-entries-${options.from}-to-${options.to}${options.details ? '-with-details' : ''}.csv"`,
    } });
    const pageSize = 50;
    const pages = Math.max(1, Math.ceil(documents.length / pageSize));
    const page = Math.min(options.page, pages);
    const counts = Object.fromEntries(['Not entered', 'Partially entered', 'Check required', 'Verification pending'].map(status => [status, documents.filter(doc => doc.status === status).length]));
    return Response.json({ rows: documents.slice((page - 1) * pageSize, page * pageSize).map(({ lines, ...doc }) => ({ ...doc,
      items: lines.filter(line => line.state !== 'Entered' && line.role !== 'charge_only').map(line => ({ id: line.id, item: line.item, state: line.state })) })),
    total: documents.length, counts, page, pages, pageSize, scannedLines: rows.length, generatedAt, note,
    sourceRange: rows.length ? { from: rows.map(row => row.voucherDate).sort()[0], to: rows.map(row => row.voucherDate).sort().at(-1) } : null }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return errorResponse(error); }
}
