import "server-only";
import { createHash } from 'node:crypto';
import { GridFSBucket } from 'mongodb';
import { plateMime, storePlateSource, extractPlateSource } from './plate-processing';

// Manual uploads and the Drive worker share the same content identity.
export async function importPlateRegister(db, { buffer, name, actor, ...source }) {
  const mimeType = plateMime(buffer), contentHash = createHash('sha256').update(buffer).digest('hex');
  const collection = db.collection('plate_imports');
  await collection.createIndex({ contentHash: 1 }, { unique: true });
  const existing = await collection.findOne({ contentHash });
  if (existing) return { record: existing, duplicate: true };
  const sourceId = await storePlateSource(buffer, name);
  const record = { ...source, name, sourceId, mimeType, contentHash, status: 'uploaded', rows: [], version: 0, createdAt: new Date(), createdBy: String(actor?.userId || 'plate-automation') };
  try {
    const { insertedId } = await collection.insertOne(record);
    return { record: { ...record, _id: insertedId }, duplicate: false };
  } catch (error) {
    await new GridFSBucket(db, { bucketName: 'plate_sources' }).delete(sourceId);
    if (error.code === 11000) return { record: await collection.findOne({ contentHash }), duplicate: true };
    throw error;
  }
}

export async function extractPlateImport(db, id, { retry = false } = {}) {
  const collection = db.collection('plate_imports');
  const record = await collection.findOneAndUpdate({ _id: id, status: { $in: retry ? ['uploaded', 'extraction_failed'] : ['uploaded'] } },
    { $set: { status: 'extracting', extractionStartedAt: new Date() }, $unset: { error: '' } }, { returnDocument: 'after' });
  if (!record) return null;
  try {
    const rows = await extractPlateSource(record);
    return await collection.findOneAndUpdate({ _id: record._id, status: 'extracting' },
      { $set: { rows, status: 'review', extractedAt: new Date() }, $inc: { version: 1 } }, { returnDocument: 'after' });
  } catch (error) {
    await collection.updateOne({ _id: record._id, status: 'extracting' }, { $set: { status: 'extraction_failed', error: String(error.message).slice(0, 1000) } });
    throw error;
  }
}
