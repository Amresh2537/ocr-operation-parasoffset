import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { productionEntryProjection, workspaceEntryProjection, readinessCandidateSummaries } from '../src/lib/entry-projections.mjs';
import { resolutionLines } from '../src/lib/review-issues.mjs';
import { groupReviewSnapshot } from '../src/lib/group-review.mjs';
import { validationFingerprint } from '../src/lib/save-prevalidation.mjs';
import { createSaveQueue } from '../src/lib/save-queue.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';

test('workspace payload keeps audit display and current approvals while omitting server-only history snapshots', async () => {
  const history = { code: 'source_review', title: 'PDF checked', reviewerName: 'Reviewer', at: '2026-10-18T08:00:00Z', remark: 'Checked PDF', snapshot: 'x'.repeat(10000), confirmedValues: { source: 'x'.repeat(10000) } };
  const row = { _id: new ObjectId(), fileId: 'file', jobNumber: 10, quantity: 100,
    originalSource: { quantity: 100 }, rawText: 'Job 10 Night', issueResolutions: [history],
    resolutionHistory: [history, { ...history, code: 'remark_update' }],
    savePrevalidation: { fingerprint: 'server-cache' }, sourceReviewApproval: { snapshot: 'source-approval' }, payload: { completedQty: 100 } };
  const db = memorySaveDb({ entries: [row] });
  const listed = await db.collection('entries').findOne({ _id: row._id }, { projection: workspaceEntryProjection });
  assert.equal(listed.savePrevalidation, undefined);
  assert.equal(listed.payload, undefined);
  assert.ok(listed.resolutionHistory.every(value => !('snapshot' in value) && !('confirmedValues' in value)));
  assert.deepEqual(listed.issueResolutions, row.issueResolutions);
  assert.deepEqual(listed.sourceReviewApproval, row.sourceReviewApproval);
  assert.deepEqual(resolutionLines(listed), resolutionLines(row));
  assert.equal(groupReviewSnapshot(listed), groupReviewSnapshot(row));
  const reviewed = await db.collection('entries').findOne({ _id: row._id }, { projection: productionEntryProjection });
  assert.deepEqual(reviewed, row, 'Review/save still loads all original validation evidence');
});

test('review projection removes a historical inventory while retaining source and validation evidence', async () => {
  const row = { _id: new ObjectId(), originalSource: { quantity: 100 }, rawText: 'Job 10 Night',
    quantity: 100, issueResolutions: [{ code: 'source_review' }], attemptId: 'intent',
    saveQueue: { jobId: 'job', status: 'RUNNING' },
    autoReadiness: { suggestedJobCardNumber: 10, candidates: [{ description: 'x'.repeat(940000) }] } };
  const db = memorySaveDb({ entries: [row] });
  const loaded = await db.collection('entries').findOne({ _id: row._id }, { projection: productionEntryProjection });
  assert.equal(loaded.autoReadiness.candidates, undefined);
  assert.equal(loaded.autoReadiness.suggestedJobCardNumber, 10);
  assert.deepEqual(loaded.issueResolutions, row.issueResolutions);
  assert.deepEqual(loaded.saveQueue, row.saveQueue);
  assert.equal(loaded.attemptId, 'intent');
  assert.equal(validationFingerprint(loaded), validationFingerprint(row));
  assert.ok(JSON.stringify(loaded).length < 1000);
});

test('queue snapshot avoids inventory reads and retains saved completion and warning state', async () => {
  const id = new ObjectId();
  const row = { _id: id, jobCardNumber: 10, selectedOperationId: 20, quantity: 100,
    workDate: '2026-10-13', shift: 'Night', status: 'SAVED', completionId: 30,
    savedBy: 'reviewer', savedByDisplayName: 'Reviewer', overQuantity: { override: true },
    saveQueue: { jobId: 'job', status: 'SAVED', result: { completionId: 30 } },
    autoReadiness: { candidates: [{ description: 'x'.repeat(940000) }] } };
  const db = memorySaveDb({ entries: [row], production_save_queue: [{ _id: 'job', actor: 'reviewer',
    batchId: 'batch', entryId: String(id), status: 'SAVED', createdAt: new Date() }] });
  const reads = [];
  const originalCollection = db.collection;
  db.collection = name => {
    const collection = originalCollection(name);
    if (name === 'entries') {
      const find = collection.find;
      collection.find = (query, options) => {
        const cursor = find(query, options);
        const toArray = cursor.toArray;
        cursor.toArray = async () => { const rows = await toArray(); reads.push(...rows); return rows; };
        return cursor;
      };
    }
    return collection;
  };
  const snapshot = await createSaveQueue({ db, actor: 'reviewer' }).snapshot();
  assert.ok(reads.every(value => !value.autoReadiness));
  assert.equal(snapshot.entries[0].completionId, 30);
  assert.equal(snapshot.entries[0].savedByDisplayName, 'Reviewer');
  assert.deepEqual(snapshot.entries[0].overQuantity, { override: true });
  assert.equal(snapshot.entries[0].saveQueue.result.completionId, 30);
});

test('readiness stores compact alternatives with exact-number matches beyond the shortlist', () => {
  const cards = Array.from({ length: 1000 }, (_, index) => ({ cardKey: String(index), jobCardNumber: index,
    idMatch: index === 999, nameConflict: index === 999, description: 'x'.repeat(1000) }));
  const summaries = readinessCandidateSummaries(cards);
  assert.equal(summaries.length, 11);
  assert.ok(summaries.some(card => card.jobCardNumber === 999 && card.nameConflict));
  assert.ok(JSON.stringify(summaries).length < 2000);
});
