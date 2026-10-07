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
      return Response.json({ row: { ...row, id: String(row._id), fileId: String(row.fileId || '') } });
    }
    const key = params.get('key');
    if (key) {
      const parsed = JSON.parse(key);
      const file = String(parsed[0] || '');
      const query = ObjectId.isValid(file) ? { fileId: new ObjectId(file) } : { fileName: file };
      const rows = (await db.collection('entries').find(query).toArray()).filter(row => erpGroupKey(row) === key && !['REJECTED', 'SUPERSEDED'].includes(row.status));
      return Response.json({ rows: rows.sort((left, right) => Number(left.page) - Number(right.page) || String(left.sourceRow).localeCompare(String(right.sourceRow), undefined, { numeric: true })).map(groupRowView) });
    }
    return Response.json({ groups: erpGroupList(await db.collection('entries').find({}, { projection: groupListProjection }).toArray()) });
  } catch (error) { return errorResponse(error, 400); }
}
