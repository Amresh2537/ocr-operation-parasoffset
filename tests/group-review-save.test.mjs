import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { groupReviewSnapshot } from '../src/lib/group-review.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';

test('group confirmation cannot override a later fresh pending drop, even through direct save', async () => {
  const row = { _id: new ObjectId(), status: 'MATCHED', reviewed: true, jobNumber: 123, jobCardNumber: 306, jobCardKey: 'jc-306', jobName: 'Dinosaur World', selectedOperationId: 5405, actualMachineId: 12, quantity: 80, workDate: '2026-09-28', processType: 'AUTO LAMINATION', sourceMachineName: 'AUTO LAMINATION', shift: 'Day', remarks: 'Source checked', reviewNote: 'Checked group against source', updatedAt: new Date() };
  row.groupConfirmation = { reviewer: 'reviewer', at: new Date(), snapshot: groupReviewSnapshot(row) };
  const db = memorySaveDb({ entries: [row] });
  const methods = [];
  const { saveApprovedEntry } = await applicationModule('src/lib/pdf-save.js', {
    database: async () => db,
    requireErpSession: async () => ({ user: { userId: 'reviewer' } }),
    userNameForAudit: async () => 'Reviewer',
    acquireSaveLock: async () => 'mock-lock', releaseSaveLock: async () => {}, operationLockKey: () => 'mock-key',
    assessCanonicalEntry: async source => ({ canonical: source, selectedCard: {}, warnings: [] }),
    findSavedCompletion: async () => { throw new Error('Readback must never be reached.'); },
    erpRequest: async method => {
      methods.push(method);
      assert.equal(method, 'GET', 'Group confirmation must not authorize an excess ERP write.');
      return { code: 200, body: { pendingQty: 20, completions: [] } };
    },
    invalidatePdfErpMasterCache: () => {},
  }, new Set(['src/lib/mongodb.js', 'src/lib/erp.js', 'src/lib/erp-entry.js', 'src/lib/saved-user-display.mjs', 'src/lib/save-lock.mjs', 'src/lib/pdf-erp-cache.js']));
  const previousMode = process.env.PDF_ERP_WRITE_MODE;
  // Exercise the production branch against injected mocks only; no env file/network.
  process.env.PDF_ERP_WRITE_MODE = 'live';
  try {
    await assert.rejects(saveApprovedEntry(String(row._id), { directSave: true }), error => error.requiresConfirmation && error.reasonCode === 'save_warning_confirmation_required');
    assert.deepEqual(methods, ['GET']);
    assert.equal(row.attemptId, undefined);
    assert.equal(db.state.production_save_attempts[0].writeAttempted, false);
  } finally {
    if (previousMode === undefined) delete process.env.PDF_ERP_WRITE_MODE;
    else process.env.PDF_ERP_WRITE_MODE = previousMode;
  }
});
