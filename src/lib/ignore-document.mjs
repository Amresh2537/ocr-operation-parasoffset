import { canIgnoreEntry, ignoreChanges, isExcludedSource } from './handled-source.mjs';
import { isCompletedWork } from './completed-work.mjs';

// The PDF hash is obtained before this transaction. A concurrent extraction,
// review or save conflicts with these writes rather than losing its outcome.
export async function ignoreDocument(db, fileId, expectedFile, contentHash, actor) {
  const session = db.client.startSession();
  try {
    return await session.withTransaction(async () => {
      const options = { session };
      const files = db.collection('files'), entries = db.collection('entries');
      const file = await files.findOne({ _id: fileId }, options);
      if (file?.status === 'IGNORED') return { status: 'IGNORED', ignoredCount: 0 };
      if (!file || file.status === 'EXTRACTING' || file.status === 'DUPLICATE'
        || String(file.updatedAt) !== String(expectedFile.updatedAt) || file.status !== expectedFile.status
        || (file.contentHash && file.contentHash !== contentHash)) {
        throw Object.assign(new Error('Document changed or is processing. Refresh before ignoring.'), { status: 409 });
      }
      const rows = await entries.find({ fileId }, options).toArray();
      if (rows.some(row => ['PREPARING', 'QUEUED', 'RUNNING'].includes(row.saveQueue?.status)
        || (!canIgnoreEntry(row) && !isCompletedWork(row) && !isExcludedSource(row)))) {
        throw Object.assign(new Error('Document has a pending ERP write or verification. Resolve it before ignoring.'), { status: 409 });
      }
      const now = new Date();
      const changes = ignoreChanges(actor, now);
      const ids = rows.filter(canIgnoreEntry).map(row => row._id);
      if (ids.length) await entries.updateMany({ _id: { $in: ids } }, changes, options);
      await files.updateOne({ _id: fileId }, { ...changes, $set: { ...changes.$set, contentHash, error: null } }, options);
      return { status: 'IGNORED', ignoredCount: ids.length };
    }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
  } finally { await session.endSession(); }
}
