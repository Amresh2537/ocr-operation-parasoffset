import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { latestSaveResults, saveQueueMessage } from '../src/lib/save-result-view.mjs';
import { createSaveQueue } from '../src/lib/save-queue.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';

test('one latest result per row preserves confirmation details and unique React row keys', () => {
  const confirmation = { id: 'row', jobId: 'new', status: 'CONFIRMATION_REQUIRED', requiresConfirmation: true, warningConfirmationToken: 'mock-token', warnings: ['Check quantity'] };
  const results = latestSaveResults([confirmation, { id: 'row', jobId: 'old', status: 'QUEUED' }, { id: 'other', status: 'SAVED' }]);
  assert.deepEqual(results, [confirmation, { id: 'other', status: 'SAVED' }]);
  assert.equal(new Set(results.map(row => row.id)).size, results.length);
  assert.match(saveQueueMessage(results), /ready to save/);
  assert.doesNotMatch(saveQueueMessage(results), /queued/);
});

test('current job wins over historical confirmation even when timestamps tie or history is out of order', () => {
  const old = { id: 'row', jobId: 'old', status: 'CONFIRMATION_REQUIRED' };
  const current = { id: 'row', jobId: 'new', status: 'QUEUED' };
  const rows = [{ id: 'row', saveQueue: { jobId: 'new' } }];
  assert.deepEqual(latestSaveResults([old, current], rows), [current]);
  assert.deepEqual(latestSaveResults([old], rows), []);
  assert.match(saveQueueMessage([current]), /Saving/);
  assert.doesNotMatch(saveQueueMessage([current]), /confirmation/);
});

test('mixed progress distinguishes waiting confirmation, saving, readback verified and uncertain results', () => {
  assert.match(saveQueueMessage([{ id: '1', status: 'CONFIRMATION_REQUIRED' }, { id: '2', status: 'RUNNING' }]), /ready to save.*1 row\(s\) Saving/);
  assert.match(saveQueueMessage([{ id: '1', status: 'SAVED' }, { id: '2', status: 'VERIFICATION_REQUIRED' }]), /1\/2.*Saved.*Needs Verify/);
  assert.doesNotMatch(saveQueueMessage([{ id: '1', status: 'SKIPPED' }]), /queued/);
});

test('real queue history across confirmation/requeue presents only current row result at every transition', async () => {
  const row = { _id: new ObjectId(), jobNumber: 1, jobCardNumber: 100, selectedOperationId: 5, actualMachineId: 7, processType: 'PRINTING', quantity: 10, workDate: '2026-09-28', status: 'MATCHED', reviewed: true };
  const db = memorySaveDb({ entries: [row] }); const id = String(row._id); let confirmed = false;
  const queue = createSaveQueue({ db, actor: 'reviewer', recordSkipped: async () => {}, now: () => new Date('2026-10-03T00:00:00Z'), save: async () => {
    if (!confirmed) throw Object.assign(Error('Check quantity'), { requiresConfirmation: true, warnings: ['Check quantity'], warningConfirmationToken: 'mock-confirmation' });
    return { status: 'SAVED', completionId: 77 };
  } });
  await queue.enqueue([id]); await queue.drain();
  let snapshot = await queue.snapshot();
  assert.match(saveQueueMessage(latestSaveResults(snapshot.results, snapshot.entries)), /ready to save/);
  await queue.enqueue([id], { warningConfirmationToken: 'mock-confirmation', overQuantityOverride: true });
  snapshot = await queue.snapshot(); assert.equal(snapshot.results.length, 2, 'Attempt history remains intact');
  let visible = latestSaveResults(snapshot.results, snapshot.entries);
  assert.equal(visible.length, 1); assert.equal(visible[0].status, 'QUEUED');
  assert.doesNotMatch(saveQueueMessage(visible), /confirmation/);
  confirmed = true; await queue.drain(); snapshot = await queue.snapshot(); visible = latestSaveResults(snapshot.results, snapshot.entries);
  assert.equal(visible.length, 1); assert.equal(visible[0].status, 'SAVED');
  assert.equal(visible[0].requiresConfirmation, undefined); assert.match(saveQueueMessage(visible), /1\/1.*Saved/);
});
