import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { reconcileCompletedWork } from '../src/lib/reconcile-completed-work.mjs';
import { completionProjection, needsWork } from '../src/lib/completed-work.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';

const saved = { _id: new ObjectId(), jobCardNumber: 1182, selectedOperationId: 10, quantity: 4500,
  workDate: '2026-09-28', shift: 'Day', status: 'SAVED', completionId: 4731, savedByDisplayName: 'MIS' };
const copy = changes => ({ ...saved, _id: new ObjectId(), status: 'PENDING_REVIEW', completionId: undefined,
  savedByDisplayName: undefined, updatedAt: new Date('2026-10-01'), ...changes });

test('new duplicate source rows are permanently completed, preserving saver evidence, on the next load', async () => {
  const duplicate = copy({ lastValidationError: 'Old duplicate warning', pendingSaveWarningToken: 'old' });
  const db = memorySaveDb({ entries: [saved, duplicate] });
  const rows = await db.collection('entries').find({}, { projection: completionProjection }).toArray();
  const resolved = await reconcileCompletedWork(db, rows);
  assert.equal(resolved.filter(needsWork).length, 0);
  assert.equal(duplicate.status, 'ALREADY_SAVED');
  assert.equal(duplicate.existingCompletion.completionId, 4731);
  assert.equal(duplicate.existingCompletion.savedByDisplayName, 'MIS');
  assert.equal(duplicate.lastValidationError, undefined);
  assert.equal(duplicate.pendingSaveWarningToken, undefined);
  await reconcileCompletedWork(db, await db.collection('entries').find({}).toArray());
  assert.equal(duplicate.events.length, 1);
  assert.equal(db.state.production_save_attempts, undefined);
});

test('different production identities and active, trial or uncertain saves remain pending', async () => {
  for (const change of [{ quantity: 4501 }, { workDate: '2026-09-29' }, { shift: 'Night' },
    { selectedOperationId: 11 }, { attemptId: 'attempt' }, { status: 'VERIFICATION_REQUIRED' },
    { status: 'ERP_REJECTED' }, { status: 'TRIAL_SAVED' },
    ...['PREPARING', 'QUEUED', 'RUNNING'].map(status => ({ saveQueue: { status } }))]) {
    const row = copy(change);
    const db = memorySaveDb({ entries: [row, saved] });
    const [result] = await reconcileCompletedWork(db, [row], [saved]);
    assert.equal(result.status, row.status);
    assert.equal(row.events, undefined);
    assert.equal(row.existingCompletion, undefined);
  }
});

test('concurrent review or queue changes win even when updatedAt has not changed', async () => {
  for (const change of [{ quantity: 5000 }, { workDate: '2026-09-29' }, { shift: 'Night' },
    { saveQueue: { status: 'QUEUED' } }, { attemptId: 'new-attempt', status: 'SENDING' },
    { rawHeaderText: 'Night shift' }, { updatedAt: new Date('2026-10-02') }]) {
    const snapshot = copy();
    const current = { ...snapshot, ...change };
    const db = memorySaveDb({ entries: [current] });
    const [result] = await reconcileCompletedWork(db, [snapshot], [saved]);
    assert.equal(result.status, current.status);
    assert.equal(result.quantity, current.quantity);
    assert.equal(result.saveQueue?.status, current.saveQueue?.status);
    assert.equal(current.existingCompletion, undefined);
    assert.equal(current.events, undefined);
  }
});


test('historical duplicate reconciliation is bounded and preserves source order with slow writes', async () => {
  const rows = Array.from({ length: 12 }, () => copy());
  const waiting = [];
  let running = 0, peak = 0;
  const db = { collection: () => ({ updateOne: () => {
    running++; peak = Math.max(peak, running);
    return new Promise(resolve => waiting.push(() => { running--; resolve({ modifiedCount: 1 }); }));
  } }) };
  const pending = reconcileCompletedWork(db, rows, [saved]);
  assert.equal(waiting.length, 4, 'start independent writes without waiting for the first network reply');
  for (let batch = 0; batch < 3; batch++) {
    waiting.splice(0).reverse().forEach(release => release());
    await new Promise(resolve => setImmediate(resolve));
  }
  const resolved = await pending;
  assert.equal(peak, 4, 'leave database capacity for foreground requests');
  assert.deepEqual(resolved.map(row => String(row._id)), rows.map(row => String(row._id)));
  assert.ok(resolved.every(row => row.status === 'ALREADY_SAVED'));
});
