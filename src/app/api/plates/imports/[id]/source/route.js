import { database } from '@/lib/mongodb';
import { requireErpSession } from '@/lib/erp';
import { plateId, readPlateSource } from '@/lib/plate-processing';
import { errorResponse } from '@/lib/http';
export const runtime = 'nodejs';
export async function GET(_request, { params }) {
  try {
    await requireErpSession();
    const { id } = await params, db = await database({ ensureIndexes: false, interactive: true });
    const record = await db.collection('plate_imports').findOne({ _id: plateId(id) });
    if (!record) return Response.json({ error: 'Register not found.' }, { status: 404 });
    return new Response(await readPlateSource(record), { headers: { 'Content-Type': record.mimeType, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } });
  } catch (error) { return errorResponse(error, 400); }
}
