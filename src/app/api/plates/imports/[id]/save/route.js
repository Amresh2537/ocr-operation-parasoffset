import { database } from '@/lib/mongodb';
import { requireErpSession } from '@/lib/erp';
import { plateId, publicPlateImport } from '@/lib/plate-processing';
import { submitApprovedPlates } from '@/lib/plate-save';
import { z } from 'zod';
import { errorResponse } from '@/lib/http';
export const runtime = 'nodejs';
export const maxDuration = 300;
export async function POST(request, { params }) {
  try {
    const session = await requireErpSession(), { id } = await params, db = await database();
    const collection = db.collection('plate_imports'), record = await collection.findOne({ _id: plateId(id) });
    if (!record) return Response.json({ error: 'Register not found.' }, { status: 404 });
    const body = await request.text();
    const { rowIds } = z.object({ rowIds: z.array(z.string().uuid()).min(1).max(500).optional() }).parse(body ? JSON.parse(body) : {});
    const result = await submitApprovedPlates(record, { userId: String(session.user.userId), displayName: session.user.displayName || '', phone: session.user.phone }, { db, rowIds });
    const updated = await collection.findOne({ _id: record._id });
    return Response.json({ ...result, import: publicPlateImport(updated) });
  } catch (error) { return errorResponse(error, 400); }
}
