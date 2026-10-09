import { createHash } from 'node:crypto';
import { database } from '@/lib/mongodb';
import { requireErpSession } from '@/lib/erp';
import { listDrivePdfs, downloadDrivePdf } from '@/lib/drive';
import { plateMime, storePlateSource, publicPlateImport } from '@/lib/plate-processing';
import { plateWritesEnabled } from '@/lib/plate-save';
import { MAX_PDF_BYTES } from '@/lib/config';
import { errorResponse } from '@/lib/http';
import { z } from 'zod';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
export async function GET() {
  try {
    await requireErpSession();
    const db = await database();
    const collection = db.collection('plate_imports');
    // Keep saved history from crowding pending work out of the latest records.
    const [pending, saved] = await Promise.all([
      collection.find({ $nor: [{ status: 'approved', erpStatus: 'saved' }] }, { projection: { candidates: 0 } }).sort({ createdAt: -1 }).limit(100).toArray(),
      collection.find({ $or: [{ status: 'approved', erpStatus: 'saved' }, { 'erpResults.status': { $in: ['saved', 'skipped'] } }] }, { projection: { candidates: 0 } }).sort({ erpUpdatedAt: -1, createdAt: -1 }).limit(100).toArray(),
    ]);
    const records = [...new Map([...pending, ...saved].map(record => [String(record._id), record])).values()];
    return Response.json({ imports: records.map(publicPlateImport), erpIntegrationReady: true, plateWritesEnabled: plateWritesEnabled() });
  } catch (error) { return errorResponse(error, 400); }
}
export async function POST(request) {
  try {
    const session = await requireErpSession();
    let buffer, name, driveFileId = null, modifiedTime = null;
    if ((request.headers.get('content-type') || '').includes('multipart/form-data')) {
      if (Number(request.headers.get('content-length')) > MAX_PDF_BYTES + 65536) throw new Error('Upload exceeds the 15 MB limit.');
      const form = await request.formData(), file = form.get('file');
      if (!file || typeof file.arrayBuffer !== 'function' || !file.size || file.size > MAX_PDF_BYTES) throw new Error('Choose a non-empty register under 15 MB.');
      name = file.name.slice(0, 200); buffer = Buffer.from(await file.arrayBuffer());
    } else {
      const { action, link } = z.object({ action: z.enum(['scan', 'import']), link: z.string().min(1).max(2000) }).parse(await request.json());
      const files = await listDrivePdfs(link, { plates: true });
      if (action === 'scan') return Response.json({ files });
      if (files.length !== 1) throw new Error('Select one file from the scanned folder.');
      const file = files[0];
      if (Number(file.size) > MAX_PDF_BYTES) throw new Error('Register exceeds the 15 MB limit.');
      buffer = await downloadDrivePdf(file.id, { plates: true });
      name = file.name; driveFileId = file.id; modifiedTime = file.modifiedTime;
    }
    const mimeType = plateMime(buffer), contentHash = createHash('sha256').update(buffer).digest('hex'), db = await database();
    await db.collection('plate_imports').createIndex({ contentHash: 1 }, { unique: true });
    const existing = await db.collection('plate_imports').findOne({ contentHash });
    if (existing) return Response.json({ import: publicPlateImport(existing), duplicate: true });
    const sourceId = await storePlateSource(buffer, name);
    const record = { name, sourceId, mimeType, contentHash, driveFileId, modifiedTime, status: 'uploaded', rows: [], version: 0, createdAt: new Date(), createdBy: String(session.user.userId) };
    try {
      const { insertedId } = await db.collection('plate_imports').insertOne(record);
      return Response.json({ import: publicPlateImport({ ...record, _id: insertedId }) });
    } catch (error) {
      // Concurrent identical uploads must return the one durable register.
      const { GridFSBucket } = await import('mongodb');
      await new GridFSBucket(db, { bucketName: 'plate_sources' }).delete(sourceId);
      if (error.code === 11000) return Response.json({ import: publicPlateImport(await db.collection('plate_imports').findOne({ contentHash })), duplicate: true });
      throw error;
    }
  } catch (error) { return errorResponse(error, 400); }
}
