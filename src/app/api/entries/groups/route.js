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
  try {
    await requireErpSession();
    const db = await database({ ensureIndexes: false });
    const params = new URL(request.url).searchParams;
    const rowId = params.get('rowId');
    if (rowId) {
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
      return Response.json({ row: { ...resolved, id: String(row._id), fileId: String(row.fileId || '') } });
    }
    const key = params.get('key');
    if (key) {
      const rows = await loadGroupRows(db, key);
      const fileId = String(rows[0]?.fileId || '');
      const sourceFile = ObjectId.isValid(fileId) ? await db.collection('files').findOne({ _id: new ObjectId(fileId) }, { projection: { completedPages: 1, documentComplete: 1 }, maxTimeMS: 5000 }) : null;
      return Response.json({ completed: completedSummary(rows), rows: rows.filter(needsWork).sort((left, right) => Number(left.page) - Number(right.page) || String(left.sourceRow).localeCompare(String(right.sourceRow), undefined, { numeric: true })).map(row => groupRowView(row, sourceFile)) });
    }
    if (params.get('all') !== '1') return Response.json(await loadGroupListPage(db, params.get('cursor')));
    const [sourceRows, files] = await Promise.all([
      loadGroupListEntries(db),
      db.collection('files').find({}, { projection: { _id: 1, createdAt: 1, modifiedTime: 1 } }).toArray(),
    ]);
    const entries = await reconcileCompletedWork(db, sourceRows);
    return Response.json({ groups: erpGroupList(entries, files).filter(group => group.pending > 0), completed: completedSummary(entries) });
  } catch (error) { return errorResponse(error, 400); }
}
