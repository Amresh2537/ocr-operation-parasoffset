import { productionEntryProjection, saveQueueEntryProjection } from "./entry-projections.mjs";
import { isAlreadySaved, isCompletedWork, resolveCompletedRows, completionProjection } from "./completed-work.mjs";
import { productionDuplicateKey } from './production-duplicate.mjs';
import { processingOutcome, processingSummary, temporaryFailure, logProcessing } from './processing-outcome.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { ObjectId } from 'mongodb';
import { saveBlock, saveFailure } from './save-eligibility.mjs';
import { validationFingerprint } from './save-prevalidation.mjs';
import { acquireSaveLock, releaseSaveLock, operationLockKey, SAVE_LEASE_MS } from './save-lock.mjs';

export const queueActive = status => ['PREPARING', 'QUEUED', 'RUNNING'].includes(status);

// Dependencies are authenticated server services. Persist user ID, never cookies,
// session tokens or ERP credentials. A reopened browser resumes this user's jobs.
export function createSaveQueue({ db, actor, save, recordSkipped, resolveNames = async rows => rows, now = () => new Date() }) {
  const jobs = db.collection('production_save_queue');
  const entries = db.collection('entries');
  const user = String(actor);
  async function finish(job, result) {
    const source = job.source || await entries.findOne({ _id: new ObjectId(job.entryId) }, { projection: productionEntryProjection });
    result = processingOutcome(source, result, 'save', job.attempts || 1);
    logProcessing(result);
    const finishedAt = now();
    // Persist queue outcome before its row mirror; recovery repairs the mirror.
    await jobs.updateOne({ _id: job._id, status: { $in: ['PREPARING', 'QUEUED', 'RUNNING'] } }, { $set: { status: result.status, result, finishedAt } });
    await entries.updateOne({ _id: new ObjectId(job.entryId), 'saveQueue.jobId': job._id }, { $set: { 'saveQueue.status': result.status, 'saveQueue.result': result, 'saveQueue.finishedAt': finishedAt } });
  }
  return {
    async enqueue(ids, options = {}) {
      const batchId = randomUUID();
      const results = [];
      for (const id of ids) {
        let row;
        try {
          row = await entries.findOne({ _id: new ObjectId(id) }, { projection: productionEntryProjection });
          const blocked = saveBlock(row);
          if (blocked) {
            await recordSkipped(id, blocked);
            results.push(processingOutcome(row, { id, status: 'SKIPPED', ...blocked }, 'validation'));
            continue;
          }
          const job = { _id: randomUUID(), batchId, entryId: id, actor: user, operationKey: operationLockKey(row), fingerprint: validationFingerprint(row), status: 'PREPARING', source: { fileName: row.fileName, fileId: row.fileId, page: row.page, sourceRow: row.sourceRow }, options, createdAt: now() };
          await jobs.insertOne(job);
          const claimed = await entries.updateOne({ _id: row._id, status: 'MATCHED', updatedAt: row.updatedAt, attemptId: { $exists: false }, 'saveQueue.status': { $nin: ['QUEUED', 'RUNNING'] } }, {
            $set: { saveQueue: { jobId: job._id, batchId, status: 'QUEUED', queuedAt: job.createdAt, actor: user } },
          });
          if (!claimed.modifiedCount) {
            const result = { id, status: 'SKIPPED', reasonCode: 'queue_state_changed', reason: 'Row changed or was queued by another request. Refresh before saving.' };
            await finish(job, result);
            await recordSkipped(id, result);
            results.push(result);
            continue;
          }
          await jobs.updateOne({ _id: job._id, status: 'PREPARING' }, { $set: { status: 'QUEUED' } });
          results.push(processingOutcome(row, { id, jobId: job._id, status: 'QUEUED' }, 'queue'));
        } catch (error) {
          const result = processingOutcome(row, { id, status: 'BLOCKED', ...saveFailure(error), retryable: temporaryFailure(error) }, 'queue');
          results.push(result); logProcessing(result);
        }
      }
      return { batchId, summary: processingSummary(results), queued: results.filter(row => row.status === 'QUEUED').length, results, message: 'Save queue recorded. You can continue reviewing the next row.' };
    },
    async recover() {
      const rows = await jobs.find({ actor: user, status: { $in: ['PREPARING', 'RUNNING'] } }).toArray();
      for (const job of rows) {
        if (job.status === 'RUNNING' && new Date(job.leaseUntil) > now()) continue;
        if (job.status === 'PREPARING' && now() - new Date(job.createdAt) < SAVE_LEASE_MS) continue;
        const row = await entries.findOne({ _id: new ObjectId(job.entryId) }, { projection: productionEntryProjection });
        if (row && isAlreadySaved(row)) {
          await finish(job, { id: job.entryId, status: 'ALREADY_SAVED', completionId: row.existingCompletion.completionId, message: 'Existing ERP completion verified.' });
        } else if (row?.status === 'SAVED' && row.completionId) {
          await finish(job, { id: job.entryId, status: 'SAVED', completionId: row.completionId, message: 'ERP readback already verified.' });
        } else if (row?.attemptId || ['SENDING', 'VERIFICATION_REQUIRED'].includes(row?.status)) {
          await entries.updateOne({ _id: row._id, 'saveQueue.jobId': job._id, status: { $ne: 'SAVED' } }, { $set: { status: 'VERIFICATION_REQUIRED', error: 'Save worker interrupted. Needs Verify; automatic resend blocked.' } });
          await finish(job, { id: job.entryId, status: 'VERIFICATION_REQUIRED', reasonCode: 'needs_verification', message: 'Needs Verify: interrupted write is never replayed.' });
          await db.collection('production_save_attempts').updateMany({ sourceEntryId: job.entryId, outcome: { $in: ['REQUESTED', 'SENDING'] } }, { $set: { outcome: 'VERIFICATION_REQUIRED', reasonCode: 'needs_verification', finishedAt: now(), timingStatus: 'unverified: worker interrupted' } });
        } else if (row?.saveQueue?.jobId === job._id && job.status === 'PREPARING') {
          await jobs.updateOne({ _id: job._id, status: 'PREPARING' }, { $set: { status: 'QUEUED' } });
        } else if (row?.saveQueue?.jobId === job._id && validationFingerprint(row) === job.fingerprint
          && !saveBlock(row, { queueJobId: job._id }) && !job.options?.warningConfirmationToken && !job.options?.overQuantityOverride) {
          const resumed = await jobs.updateOne({ _id: job._id, status: 'RUNNING', leaseUntil: job.leaseUntil }, { $set: { status: 'QUEUED', recoveredAt: now() } });
          if (resumed.modifiedCount) await entries.updateOne({ _id: row._id, 'saveQueue.jobId': job._id }, { $set: { 'saveQueue.status': 'QUEUED' } });
        } else {
          // Changed approvals and expired override challenges require a new decision.
          await finish(job, { id: job.entryId, status: 'BLOCKED', reasonCode: 'worker_interrupted', reason: 'Save worker interrupted before durable ERP intent. Recheck and save again.' });
        }
      }
      // Repair row mirrors if a process exited between the two outcome updates.
      const mirrors = await entries.find({ 'saveQueue.actor': user, 'saveQueue.status': { $in: ['QUEUED', 'RUNNING'] } }, { projection: { _id: 1, saveQueue: 1 } }).toArray();
      const terminal = await jobs.find({ _id: { $in: mirrors.map(row => row.saveQueue.jobId) }, actor: user, status: { $nin: ['PREPARING', 'QUEUED', 'RUNNING'] } }).toArray();
      for (const job of terminal) {
        await entries.updateOne({ _id: new ObjectId(job.entryId), 'saveQueue.jobId': job._id, 'saveQueue.status': { $in: ['QUEUED', 'RUNNING'] } }, { $set: { 'saveQueue.status': job.status, 'saveQueue.result': job.result, 'saveQueue.finishedAt': job.finishedAt } });
      }
    },
    async snapshot() {
      const [active, recent] = await Promise.all([
        jobs.find({ actor: user, status: { $in: ['PREPARING', 'QUEUED', 'RUNNING'] } }).toArray(),
        jobs.find({ actor: user }).sort({ createdAt: -1 }).limit(200).toArray(),
      ]);
      const batchIds = [...new Set([...active, ...recent].map(job => job.batchId))];
      const rows = await jobs.find({ actor: user, batchId: { $in: batchIds } }).sort({ createdAt: -1 }).toArray();
      const batches = new Map();
      for (const job of rows) {
        const batch = batches.get(job.batchId) || { batchId: job.batchId, total: 0, completed: 0 };
        batch.total += 1;
        if (!queueActive(job.status)) batch.completed += 1;
        batches.set(job.batchId, batch);
      }
      const sourceRows = await entries.find({ _id: { $in: [...new Set(rows.map(job => job.entryId))].map(id => new ObjectId(id)) } }, { projection: saveQueueEntryProjection }).toArray();
      const namedRows = await resolveNames(sourceRows);
      // Polls must not transfer the entire saved register on every tick. Only
      // unresolved source operations can need an existing completion lookup.
      const pairs = new Map(namedRows.filter(row => !isCompletedWork(row) && productionDuplicateKey(row)).map(row => {
        const pair = { jobCardNumber: Number(row.jobCardNumber), selectedOperationId: Number(row.selectedOperationId || row.operationId) };
        return [JSON.stringify(pair), pair];
      }));
      const historyQueries = [...pairs.values()].map(pair => ({
        jobCardNumber: { $in: [pair.jobCardNumber, String(pair.jobCardNumber)] },
        $or: [
          { selectedOperationId: { $in: [pair.selectedOperationId, String(pair.selectedOperationId)] } },
          { $and: [
            { $or: [{ selectedOperationId: { $exists: false } }, { selectedOperationId: { $in: [null, '', 0] } }] },
            { operationId: { $in: [pair.selectedOperationId, String(pair.selectedOperationId)] } },
          ] },
        ],
      }));
      const knownSaved = historyQueries.length ? await entries.find({ status: { $in: ['SAVED', 'ALREADY_SAVED'] }, $or: historyQueries }, { projection: completionProjection }).toArray() : [];
      const entryStates = resolveCompletedRows(namedRows, knownSaved).map(row => ({ id: String(row._id), status: row.status, saveQueue: row.saveQueue, savedAt: row.savedAt, savedBy: row.savedBy, savedByDisplayName: row.savedByDisplayName, savedByNameStatus: row.savedByNameStatus, completionId: row.completionId, existingCompletion: row.existingCompletion, duplicateBlockedReason: row.duplicateBlockedReason, overQuantity: row.overQuantity, error: row.error }));
      return { active: rows.filter(job => queueActive(job.status)).length, batches: [...batches.values()], entries: entryStates, summary: processingSummary(rows.map(job => ({ status: job.status, retried: job.attempts > 1 }))), results: rows.map(job => ({ id: job.entryId, jobId: job._id, batchId: job.batchId, status: job.status, attempts: job.attempts || 0, retried: job.attempts > 1, ...(job.result || {}) })) };
    },
    async drain() {
      await this.recover();
      const started = now();
      // Three Mongo slot locks enforce queue concurrency across Node processes.
      await Promise.all([0, 1, 2].map(async slot => {
        const slotLock = await acquireSaveLock(db, `queue-slot:${slot}`, now());
        if (!slotLock) return;
        try {
          const deferredOperations = new Set();
          while (now() - started < 240000) {
            const job = await jobs.findOneAndUpdate({ actor: user, status: 'QUEUED', operationKey: { $nin: [...deferredOperations] } }, { $set: { status: 'RUNNING', startedAt: now(), leaseUntil: new Date(now().getTime() + SAVE_LEASE_MS) }, $inc: { attempts: 1 } }, { sort: { createdAt: 1 }, returnDocument: 'after' });
            if (!job) break;
            await entries.updateOne({ _id: new ObjectId(job.entryId), 'saveQueue.jobId': job._id }, { $set: { 'saveQueue.status': 'RUNNING' } });
            let result;
            let executed = false;
            try {
              const row = await entries.findOne({ _id: new ObjectId(job.entryId) }, { projection: productionEntryProjection });
              if (validationFingerprint(row || {}) !== job.fingerprint) throw Object.assign(new Error('Approved row changed after queueing. Re-review before saving.'), { reasonCode: 'queue_state_changed' });
              executed = true;
              result = { id: job.entryId, ...await save(job.entryId, { ...job.options, queueJobId: job._id }) };
            } catch (error) {
              if (error.reasonCode === 'operation_busy') {
                deferredOperations.add(job.operationKey);
                await jobs.updateOne({ _id: job._id, status: 'RUNNING' }, { $set: { status: 'QUEUED' }, $inc: { attempts: -1 } });
                await entries.updateOne({ _id: new ObjectId(job.entryId), 'saveQueue.jobId': job._id }, { $set: { 'saveQueue.status': 'QUEUED' } });
                continue;
              }
              if (!executed) await recordSkipped(job.entryId, saveFailure(error));
              const durable = await entries.findOne({ _id: new ObjectId(job.entryId) }, { projection: productionEntryProjection });
              if (durable?.status === 'SAVED' && durable.completionId) result = { id: job.entryId, status: 'SAVED', completionId: durable.completionId, message: 'ERP readback verified; audit follow-up required.' };
              else if (durable?.attemptId) result = { id: job.entryId, status: 'VERIFICATION_REQUIRED', ...saveFailure(error), reasonCode: 'needs_verification', message: 'Needs Verify: durable write intent exists; automatic resend blocked.' };
              else if (durable && durable.status === 'MATCHED' && !error.requiresConfirmation && temporaryFailure(error)
                && job.attempts < 3 && validationFingerprint(durable) === job.fingerprint
                && !job.options?.warningConfirmationToken && !job.options?.overQuantityOverride) {
                logProcessing(processingOutcome(durable, { id: job.entryId, status: 'QUEUED', ...saveFailure(error), retryable: true }, 'save', job.attempts));
                await delay(200 * 2 ** (job.attempts - 1));
                await jobs.updateOne({ _id: job._id, status: 'RUNNING' }, { $set: { status: 'QUEUED', lastRetryCode: error.reasonCode || 'temporary_failure' } });
                await entries.updateOne({ _id: durable._id, 'saveQueue.jobId': job._id }, { $set: { 'saveQueue.status': 'QUEUED' } });
                continue;
              } else result = { id: job.entryId, status: error.requiresConfirmation ? 'CONFIRMATION_REQUIRED' : 'BLOCKED', ...saveFailure(error), httpCode: error.httpCode, retryable: temporaryFailure(error) };
            }
            await finish(job, result);
          }
        } finally { await releaseSaveLock(db, slotLock); }
      }));
    },
  };
}
