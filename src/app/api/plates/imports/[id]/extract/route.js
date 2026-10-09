import { database } from '@/lib/mongodb';
import { requireErpSession } from '@/lib/erp';
import { plateId, extractPlateSource, publicPlateImport } from '@/lib/plate-processing';
import { errorResponse } from '@/lib/http';
export const runtime = 'nodejs';
export const maxDuration = 300;
export async function POST(_request, { params }) {
  let collection, record;
  try {
    await requireErpSession();
    const { id } = await params, db = await database(); collection = db.collection('plate_imports');
    record = await collection.findOneAndUpdate({ _id: plateId(id), status: { $in: ['uploaded', 'extraction_failed'] } }, { $set: { status: 'extracting', extractionStartedAt: new Date() }, $unset: { error: '' } }, { returnDocument: 'after' });
    if (!record) return Response.json({ error: 'Register is already extracted, approved or being extracted. Refresh its status.' }, { status: 409 });
    const rows = await extractPlateSource(record);
    const saved = await collection.findOneAndUpdate({ _id: record._id, status: 'extracting' }, { $set: { rows, status: 'review', extractedAt: new Date() }, $inc: { version: 1 } }, { returnDocument: 'after' });
    return Response.json({ import: publicPlateImport(saved) });
  } catch (error) {
    if (record) await collection.updateOne({ _id: record._id, status: 'extracting' }, { $set: { status: 'extraction_failed', error: String(error.message).slice(0, 1000) } });
    return errorResponse(error, 400);
  }
}
