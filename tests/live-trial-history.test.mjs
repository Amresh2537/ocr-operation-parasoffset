import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureLiveSaveIndex } from '../src/lib/live-save-index.mjs';
import { reportRows, reportSummary, reportCsv } from '../src/lib/save-report.mjs';
import { bulkReviewEligibility } from '../src/lib/bulk-review.mjs';

test('live unique index replaces only legacy trial-inclusive index after live protection is created', async () => {
 const calls = [];
 await ensureLiveSaveIndex({
  createIndex: async (key, options) => { calls.push('create'); assert.deepEqual(key, { jobCardNumber: 1, selectedOperationId: 1, quantity: 1, workDate: 1, shift: 1 }); assert.equal(options.unique, true); assert.deepEqual(options.partialFilterExpression.status.$in, ['SENDING', 'VERIFICATION_REQUIRED', 'SAVED', 'ERP_REJECTED']); },
  listIndexes: () => ({ toArray: async () => [{ name: 'submissionKey_1', key: { submissionKey: 1 }, unique: true, sparse: true }] }),
  dropIndex: async name => { assert.equal(name, 'submissionKey_1'); calls.push('drop'); },
 });
 assert.deepEqual(calls, ['create', 'drop']);
});
test('index creation failure keeps legacy duplicate protection', async () => {
 await assert.rejects(ensureLiveSaveIndex({ createIndex: async () => { throw new Error('index unavailable'); }, dropIndex: async () => assert.fail('must not drop before protection exists') }), /index unavailable/);
});
test('reopened trial rows require individual review', () => {
 assert.match(bulkReviewEligibility({ status: 'PENDING_REVIEW', liveReReviewAt: new Date() }), /individual reviewer/);
});
test('report preserves old trial save separately through pending, uncertain and verified live states', () => {
 const historical = { status: 'TRIAL_SAVED', trialCompletionId: 't1', saveMode: 'trial', quantity: 1615, savedAt: '2026-09-29', savedBy: 'trial-reviewer' };
 for (const current of [{ status: 'PENDING_REVIEW' }, { status: 'VERIFICATION_REQUIRED', saveMode: 'live', attemptId: 'a1' }, { status: 'SAVED', saveMode: 'live', completionId: 901, savedAt: '2026-10-03', savedBy: 'live-reviewer' }]) {
  const entries = [{ id: 'e1', fileName: 'post press.pdf', trialCompletionId: 't1', trialSaveHistory: [historical], ...current }];
  const old = reportRows(entries, { mode: 'trial' }); assert.equal(old.length, 1); assert.equal(old[0].savedBy, 'trial-reviewer'); assert.equal(reportSummary(entries).trial_saved, 1);
  const rows = reportRows(entries); assert.equal(rows.length, 2); assert.equal(reportCsv(rows).split('\r\n').length, 4);
  if (current.status === 'SAVED') { assert.equal(reportRows(entries, { mode: 'live' }).length, 1); assert.equal(reportSummary(entries).saved, 1); }
  else { assert.equal(reportSummary(entries).saved, 0); assert.equal(rows[1].savedAt, undefined); }
 }
});
