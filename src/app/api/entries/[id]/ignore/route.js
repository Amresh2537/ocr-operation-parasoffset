import { ObjectId } from 'mongodb';
import { database } from '@/lib/mongodb';
import { requireErpSession } from '@/lib/erp';
import { errorResponse } from '@/lib/http';
import { ignoreEntryFilter, ignoreChanges } from '@/lib/handled-source.mjs';

export const runtime = 'nodejs';

export async function POST(_request, { params }) {
  try {
    const session = await requireErpSession();
    const { id } = await params;
    if (!ObjectId.isValid(id)) throw new Error('Invalid extracted entry.');
    const db = await database();
    const _id = new ObjectId(id);
    const result = await db.collection('entries').updateOne({ _id, ...ignoreEntryFilter }, ignoreChanges(session.user));
    if (!result.modifiedCount) {
      const row = await db.collection('entries').findOne({ _id });
      if (row?.status !== 'IGNORED') return Response.json({ error: 'Entry changed or has an ERP save in progress. Refresh before ignoring.' }, { status: 409 });
    }
    return Response.json({ status: 'IGNORED', message: 'Entry ignored and handled. Future uploads will not require this entry again.' });
  } catch (error) { return errorResponse(error, 400); }
}
