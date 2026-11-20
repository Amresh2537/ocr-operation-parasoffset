import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchMissingJob, dispatchMissingJobExpression } from '../src/lib/dispatch-missing-job.mjs';
import { dispatchListQuery, dispatchPendingStates } from '../src/lib/dispatch-entry-list.mjs';
import { dispatchRecordedFilter } from '../src/lib/dispatch-register-analytics.mjs';

test('missing JC includes blanks, placeholders and unconfirmed suggestions, but excludes confirmed assignments', () => {
  for (const row of [{}, { jobReference: '0' }, { jobReference: 'Not supplied' }, { jobReference: '1118, 1119' }, { suggestedMatch: { jobCardNo: 1118 } }, { processingState: 'REVIEW_REQUIRED', proposedPayloads: [{ jobCardNo: 1118 }] }]) assert.equal(dispatchMissingJob(row), true, JSON.stringify(row));
  for (const row of [{ jobReference: '1118' }, { jobReference: 'JOB:- 1118' }, { jobReference: 'JC 001118' }, { overrides: { values: { jobCardNo: '1118' } } }, { automaticMatch: { jobCardNo: 1118 } }, { existingDispatch: { jobCardNo: 1118 } }, { processingState: 'READY_TO_POST', proposedPayloads: [{ jobCardNo: 1118 }] }, { overrides: { values: { orderId: 1942 } }, proposedPayloads: [{ jobCardNo: 1118 }] }]) assert.equal(dispatchMissingJob(row), false, JSON.stringify(row));
});
test('missing JC query is server-filtered and pending by default, independent of page and buyer filters', () => {
  const params = new URLSearchParams({ missingJob: '1', page: '3', client: 'RAMSONS' });
  const { filter, page } = dispatchListQuery(params);
  assert.equal(page, 3);
  assert.ok(filter.$and.some(clause => JSON.stringify(clause.$expr) === JSON.stringify(dispatchMissingJobExpression())));
  assert.deepEqual(filter.$and.find(clause => clause.processingState), { processingState: { $in: dispatchPendingStates } });
  assert.ok(filter.$and.some(clause => clause.partyName));
  assert.ok(filter.$and.some(clause => clause.quantityRole?.$ne === 'charge_only'));
  assert.throws(() => dispatchListQuery(new URLSearchParams({ missingJob: 'yes' })), /Invalid missing JOB/);
});
test('overview retains the missing-JC scope and explicit status replaces default pending', () => {
  const filter = dispatchRecordedFilter(new URLSearchParams({ missingJob: '1' }));
  assert.ok(filter.$and.some(clause => JSON.stringify(clause.$expr) === JSON.stringify(dispatchMissingJobExpression())));
  assert.ok(!filter.$and.some(clause => clause.processingState?.$in === dispatchPendingStates));
});
