import { database } from '@/lib/mongodb';
import { requireErpSession } from '@/lib/erp';
import { plateId, publicPlateImport } from '@/lib/plate-processing';
import { errorResponse } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(_request, { params }) {
  try {
    await requireErpSession();
    const { id } = await params;
    const db = await database({ ensureIndexes: false, interactive: true });
    const record = await db.collection('plate_imports').findOne({ _id: plateId(id) }, { projection: { candidates: 0 } });
    if (!record) return Response.json({ error: 'Register not found.' }, { status: 404 });
    return Response.json({ import: publicPlateImport(record) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return errorResponse(error, 400); }
}
