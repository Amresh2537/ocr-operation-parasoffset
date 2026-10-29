import { createHash, randomUUID } from 'node:crypto';
import { driveFolderLink } from './drive-folder-selection.mjs';
import { safeDiagnostic } from './processing-outcome.mjs';
import { PLATE_SOURCE_MIMES } from './plate-source-types.mjs';

export function plateAutomationEnabled(env = process.env) {
  return (env.PLATE_AUTOMATION_ENABLED ?? env.PDF_AUTOMATION_ENABLED) === 'true';
}

export async function plateAutomationState(db) {
  const [settings, pending] = await Promise.all([
    db.collection('app_settings').findOne({ _id: 'plate-automation' }),
    db.collection('plate_drive_queue').find({ status: { $in: ['queued', 'importing', 'failed'] } }, { projection: { name: 1, status: 1, error: 1 } }).toArray(),
  ]);
  return { folder: settings?.folder || '', backgroundEnabled: plateAutomationEnabled(), scan: settings?.scan, process: settings?.process,
    queued: pending.filter(file => file.status !== 'failed').length, failures: pending.filter(file => file.status === 'failed').slice(0, 5) };
}

// Metadata is queued first; each process request downloads/extracts one register
// within its own function deadline. The database lease spans tabs and cron runs.
export async function runPlateAutomation({ db, stage, link, actor, list, importFile, extract, aiReady, retryDownloads = false, maxBytes = 15 * 1024 * 1024, now = new Date() }) {
  if (!['scan', 'process'].includes(stage)) throw new Error('Use stage=scan or stage=process.');
  if (link && !driveFolderLink(link)) throw new Error('Choose a valid Google Drive folder for automatic plate extraction.');
  const owner = randomUUID(), locks = db.collection('plate_automation_locks'), lockId = stage;
  await locks.deleteOne({ _id: lockId, expiresAt: { $lte: now } });
  try { await locks.insertOne({ _id: lockId, owner, expiresAt: new Date(now.getTime() + 6 * 60 * 1000) }); }
  catch (error) { if (error.code === 11000) return { status: 'busy', stage }; throw error; }
  const settings = db.collection('app_settings'), queue = db.collection('plate_drive_queue');
  try {
    const config = await settings.findOne({ _id: 'plate-automation' });
    let result;
    if (stage === 'scan') {
      const folder = driveFolderLink(link || config?.folder);
      if (!folder) result = { status: 'no_folder', stage };
      else {
        const files = await list(folder);
        // A successfully checked empty folder must also keep being watched.
        await settings.updateOne({ _id: 'plate-automation' }, { $set: { folder, ...(actor ? { registeredBy: actor } : {}) } }, { upsert: true });
        let added = 0, skippedLarge = 0;
        for (const file of files.filter(file => PLATE_SOURCE_MIMES.includes(file.mimeType))) {
          if (Number(file.size) > maxBytes) { skippedLarge++; continue; }
          const key = createHash('sha256').update(JSON.stringify([file.id, file.modifiedTime || 'unknown'])).digest('hex');
          // _id uniqueness also deduplicates overlapping browser/scheduler scans.
          try {
            await queue.insertOne({ _id: key, driveFileId: file.id, name: file.name, mimeType: file.mimeType, modifiedTime: file.modifiedTime || 'unknown',
              sourceLink: folder, actor: actor || config?.registeredBy, status: 'queued', createdAt: now });
            added++;
          } catch (error) {
            if (error.code !== 11000) throw error;
            // Only an explicit user trigger retries failed downloads. Imported
            // records, including failed/unknown AI calls, remain untouched.
            if (retryDownloads) await queue.updateOne({ _id: key, status: 'failed' }, { $set: { status: 'queued' }, $unset: { error: '' } });
          }
        }
        result = { status: 'completed', stage, added, skippedLarge, checkedAt: now.toISOString() };
      }
    } else if (!await aiReady()) {
      result = { status: 'paused', stage, message: 'Connect AI and select a model to resume automatic plate extraction.' };
    } else {
      // Resume only imports that have not sent an AI request. Failed/extracting
      // records are held for explicit recovery, never automatically billed again.
      let record = await db.collection('plate_imports').findOne({ automaticExtraction: true, status: 'uploaded' });
      if (!record) {
        // A terminated download is safe to reclaim; content hashing handles an
        // import that committed just before its queue receipt was persisted.
        await queue.updateMany({ status: 'importing', startedAt: { $lte: new Date(now.getTime() - 6 * 60 * 1000) } }, { $set: { status: 'queued' } });
        const file = await queue.findOneAndUpdate({ status: 'queued' }, { $set: { status: 'importing', startedAt: now } }, { sort: { createdAt: 1, _id: 1 }, returnDocument: 'after' });
        if (file) {
          try {
            record = await importFile(file);
            await queue.updateOne({ _id: file._id }, { $set: { status: 'imported', importId: record._id, finishedAt: new Date() } });
          } catch (error) {
            await queue.updateOne({ _id: file._id }, { $set: { status: 'failed', error: safeDiagnostic(error.message), finishedAt: new Date() } });
            throw error;
          }
        }
      }
      if (!record) result = { status: 'idle', stage };
      else if (record.status !== 'uploaded') result = { status: 'completed', stage, importId: String(record._id), duplicate: true };
      else {
        const extracted = await extract(record._id);
        result = { status: extracted ? 'completed' : 'busy', stage, importId: String(record._id) };
      }
    }
    await settings.updateOne({ _id: 'plate-automation' }, { $set: { [stage]: { ...result, finishedAt: new Date() } } }, { upsert: true });
    return result;
  } catch (error) {
    await settings.updateOne({ _id: 'plate-automation' }, { $set: { [stage]: { status: 'failed', finishedAt: new Date(), error: safeDiagnostic(error.message) } } }, { upsert: true });
    throw error;
  } finally { await locks.deleteOne({ _id: lockId, owner }); }
}
