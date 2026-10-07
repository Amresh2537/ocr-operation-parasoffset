import { completedSummary, completionProjection, resolveCompletedRows, needsWork } from "@/lib/completed-work.mjs";
import { ObjectId } from 'mongodb';
import { database } from '@/lib/mongodb';
import { requireErpSession } from '@/lib/erp';
import { errorResponse } from '@/lib/http';
import { erpGroupList, erpGroupKey, groupListProjection, groupRowView } from '@/lib/erp-groups.mjs';
export const runtime = 'nodejs';
export async function GET(request) {
  try {
    await requireErpSession();
    const db = await database();
    const params = new URL(request.url).searchParams;
    const rowId = params.get('rowId');
    if (rowId) {
      if (!ObjectId.isValid(rowId)) throw new Error('Invalid row ID.');
      const row = await db.collection('entries').findOne({ _id: new ObjectId(rowId) });
      if (!row) return Response.json({ error: 'Row not found.' }, { status: 404 });
      const known = row.jobCardNumber && row.selectedOperationId ? await db.collection('entries').find({
        jobCardNumber: row.jobCardNumber, selectedOperationId: row.selectedOperationId,
        status: { $in: ['SAVED', 'ALREADY_SAVED'] },
      }, { projection: completionProjection }).toArray() : [];
      const resolved = resolveCompletedRows([row], known)[0];
      return Response.json({ row: { ...resolved, id: String(row._id), fileId: String(row.fileId || '') } });
    }
    const key = params.get('key');
    if (key) {
      const parsed = JSON.parse(key);
      const file = String(parsed[0] || '');
      const query = ObjectId.isValid(file) ? { fileId: new ObjectId(file) } : { fileName: file };
      const local = await db.collection('entries').find(query).toArray();
      const saved = await db.collection('entries').find({ status: { $in: ['SAVED', 'ALREADY_SAVED'] } }, { projection: completionProjection }).toArray();
      const rows = resolveCompletedRows(local, saved).filter(row => erpGroupKey(row) === key && !['REJECTED', 'SUPERSEDED'].includes(row.status));
      return Response.json({ completed: completedSummary(rows), rows: rows.filter(needsWork).sort((left, right) => Number(left.page) - Number(right.page) || String(left.sourceRow).localeCompare(String(right.sourceRow), undefined, { numeric: true })).map(groupRowView) });
    }
    const entries = resolveCompletedRows(await db.collection('entries').find({}, { projection: groupListProjection }).toArray());
    return Response.json({ groups: erpGroupList(entries), completed: completedSummary(entries) });
  } catch (error) { return errorResponse(error, 400); }
}
