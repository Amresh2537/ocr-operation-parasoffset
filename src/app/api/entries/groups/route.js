import { reconcileCompletedWork } from '@/lib/reconcile-completed-work.mjs';
import { completedSummary, completionProjection, needsWork } from "@/lib/completed-work.mjs";
import { productionEntryProjection } from "@/lib/entry-projections.mjs";
import { ObjectId } from 'mongodb';
import { database } from '@/lib/mongodb';
import { requireErpSession } from '@/lib/erp';
import { errorResponse } from '@/lib/http';
import { erpGroupList, loadGroupRows, loadGroupListEntries, groupRowView } from '@/lib/erp-groups.mjs';
import { loadGroupListPage } from '@/lib/erp-group-pages.mjs';
export const runtime = 'nodejs';
export async function GET(request) {
  const started = performance.now();
  let last = started;
  let kind = 'list';
  const phases = [];
  const mark = name => { const now = performance.now(); phases.push({ name, ms: now - last }); last = now; };
  const timing = () => [...phases.map(phase => `${phase.name};dur=${phase.ms.toFixed(1)}`), `total;dur=${(performance.now() - started).toFixed(1)}`].join(', ');
  const reply = body => {
    mark('work');
    if (process.env.NODE_ENV === 'development') console.info('[group-load]', JSON.stringify({ kind, ...Object.fromEntries(phases.map(phase => [phase.name, Math.round(phase.ms)])), total: Math.round(performance.now() - started) }));
    return Response.json(body, { headers: { 'Server-Timing': timing(), 'Cache-Control': 'private, no-store' } });
  };
  try {
    await requireErpSession();
    mark('auth');
    const db = await database({ ensureIndexes: false, interactive: true });
    mark('db');
    const params = new URL(request.url).searchParams;
    if (params.has('cursor')) kind = 'older';
    const rowId = params.get('rowId');
    if (rowId) {
      kind = 'row';
      if (!ObjectId.isValid(rowId)) throw new Error('Invalid row ID.');
      const row = await db.collection('entries').findOne({ _id: new ObjectId(rowId) }, { projection: productionEntryProjection });
      if (!row) return Response.json({ error: 'Row not found.' }, { status: 404 });
      const known = row.jobCardNumber && row.selectedOperationId ? await db.collection('entries').find({
        jobCardNumber: { $in: [Number(row.jobCardNumber), String(row.jobCardNumber)] },
        selectedOperationId: { $in: [Number(row.selectedOperationId), String(row.selectedOperationId)] },
        status: { $in: ['SAVED', 'ALREADY_SAVED'] },
      }, { projection: completionProjection }).toArray() : [];
      const [resolved] = await reconcileCompletedWork(db, [row], known);
      if (!resolved) return Response.json({ error: 'Row not found.' }, { status: 404 });
      return reply({ row: { ...resolved, id: String(row._id), fileId: String(row.fileId || '') } });
    }
    const key = params.get('key');
    if (key) {
      kind = 'rows';
      const rows = await loadGroupRows(db, key);
      const fileId = String(rows[0]?.fileId || '');
      const sourceFile = ObjectId.isValid(fileId) ? await db.collection('files').findOne({ _id: new ObjectId(fileId) }, { projection: { completedPages: 1, documentComplete: 1 }, maxTimeMS: 5000 }) : null;
      return reply({ completed: completedSummary(rows), rows: rows.filter(needsWork).sort((left, right) => Number(left.page) - Number(right.page) || String(left.sourceRow).localeCompare(String(right.sourceRow), undefined, { numeric: true })).map(row => groupRowView(row, sourceFile)) });
    }
    if (params.get('all') !== '1') return reply(await loadGroupListPage(db, params.get('cursor'), { signal: request.signal }));
    const [sourceRows, files] = await Promise.all([
      loadGroupListEntries(db, { signal: request.signal }),
      db.collection('files').find({}, { projection: { _id: 1, createdAt: 1, modifiedTime: 1 } }).toArray(),
    ]);
    const entries = await reconcileCompletedWork(db, sourceRows);
    return reply({ groups: erpGroupList(entries, files).filter(group => group.pending > 0), completed: completedSummary(entries) });
  } catch (error) {
    const response = errorResponse(error, 400);
    response.headers.set('Server-Timing', timing());
    return response;
  }
}
