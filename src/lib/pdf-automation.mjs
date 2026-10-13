import { randomUUID } from 'node:crypto';
import { scannedDriveFolders } from './drive-folder-selection.mjs';
import { nextAutomaticExtraction } from './auto-extraction.mjs';
import { safeDiagnostic } from './processing-outcome.mjs';

// Scan and process are separate invocations so each fits the function deadline.
export async function runPdfAutomation({ db, stage, scan, extract, recover, now = new Date() }) {
  const owner = randomUUID();
  const locks = db.collection('pdf_extraction_locks');
  const lockId = `automation-${stage}`;
  await locks.deleteOne({ _id: lockId, expiresAt: { $lte: now } });
  try {
    await locks.insertOne({ _id: lockId, owner, expiresAt: new Date(now.getTime() + 6 * 60 * 1000) });
  } catch (error) {
    if (error.code === 11000) return { status: 'busy', stage };
    throw error;
  }
  const settings = db.collection('app_settings');
  try {
    await settings.updateOne({ _id: 'pdf-automation' }, { $set: { [stage]: { status: 'running', startedAt: now } } }, { upsert: true });
    let result;
    if (stage === 'scan') {
      const sources = db.collection('pdf_automation_sources');
      // Existing installations already carry their approved folder on file records.
      const files = await db.collection('files').find({}, { projection: { sourceLink: 1 } }).toArray();
      for (const link of scannedDriveFolders(files)) {
        await sources.updateOne({ _id: link }, { $setOnInsert: { createdAt: now, lastCheckedAt: new Date(0) } }, { upsert: true });
      }
      const folder = await sources.findOne({}, { sort: { lastCheckedAt: 1, _id: 1 } });
      if (!folder) result = { status: 'no_folder', stage };
      else {
        try { result = { status: 'completed', stage, folder: folder._id, ...await scan(db, folder._id) }; }
        catch (error) {
          // Rotate after a failed check too, so one inaccessible folder cannot starve others.
          await sources.updateOne({ _id: folder._id }, { $set: { lastCheckedAt: new Date(), error: safeDiagnostic(error.message) } });
          throw error;
        }
      }
    } else {
      await recover(db);
      const files = await db.collection('files').find({ status: { $in: ['QUEUED', 'FAILED', 'PARTIAL', 'EXTRACTING'] } }).toArray();
      const file = nextAutomaticExtraction(files.map(({ _id, ...file }) => ({ ...file, id: String(_id) })),
        { erpLoggedIn: true, mongodb: true, openai: true, driveAuth: true });
      if (!file) result = { status: files.some(file => file.status === 'EXTRACTING') ? 'busy' : 'idle', stage };
      else {
        const response = await extract(new Request('http://internal/extract', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ automatic: true }),
        }), { params: Promise.resolve({ id: file.id }) });
        const body = await response.json();
        if (!response.ok && response.status !== 409) throw new Error(body.error || 'Background extraction failed.');
        result = { status: response.status === 409 ? 'busy' : 'completed', stage, fileId: file.id, message: body.message };
      }
    }
    await settings.updateOne({ _id: 'pdf-automation' }, { $set: { [stage]: { ...result, startedAt: now, finishedAt: new Date() } } });
    return result;
  } catch (error) {
    await settings.updateOne({ _id: 'pdf-automation' }, { $set: { [stage]: { status: 'failed', startedAt: now, finishedAt: new Date(), error: safeDiagnostic(error.message) } } });
    throw error;
  } finally {
    await locks.deleteOne({ _id: lockId, owner });
  }
}
