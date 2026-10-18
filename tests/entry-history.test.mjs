import test from 'node:test';
import assert from 'node:assert/strict';
import { entryStatusFilters, entryMatchesStatus, savedHistory } from '../src/lib/entry-history.mjs';
test('status filters cover all requested states; trial is never reported as saved in ERP', () => {
  assert.deepEqual(entryStatusFilters.map(([, label]) => label), ['All', 'Pending', 'Saved', 'Needs Verify', 'Rejected', 'Ignored']);
  for (const status of ['PENDING_REVIEW', 'MATCHED']) assert.equal(entryMatchesStatus({ status }, 'pending'), true);
  for (const status of ['SENDING', 'VERIFICATION_REQUIRED']) assert.equal(entryMatchesStatus({ status }, 'needs_verify'), true);
  for (const status of ['REJECTED', 'ERP_REJECTED']) assert.equal(entryMatchesStatus({ status }, 'rejected'), true);
  assert.equal(entryMatchesStatus({ status: 'TRIAL_SAVED' }, 'saved'), false); assert.equal(entryMatchesStatus({ status: 'TRIAL_SAVED' }, 'all'), true);
});
test('after successful refresh saved row leaves pending and appears in saved with audit fields', () => {
  const row = { status: 'MATCHED' }; assert.equal(entryMatchesStatus(row, 'pending'), true);
  Object.assign(row, { status: 'SAVED', completionId: 77, savedAt: '2026-10-02T10:00:00Z', savedBy: 'reviewer' });
  assert.equal(entryMatchesStatus(row, 'pending'), false); assert.equal(entryMatchesStatus(row, 'saved'), true);
  assert.deepEqual(savedHistory(row), { completionId: 77, savedAt: row.savedAt, savedBy: 'reviewer' });
});
test('legacy saved fields use only saved-event evidence; unknown history stays unverified', () => {
  assert.equal(savedHistory({ events: [{ status: 'SAVED', at: '2026-10-02' }] }).savedAt, '2026-10-02');
  assert.deepEqual(savedHistory({ updatedAt: '2026-10-02' }), { completionId: 'unverified', savedAt: null, savedBy: 'Unknown user (unverified)' });
});
