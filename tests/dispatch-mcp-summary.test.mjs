import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchMcpPostingSummary, dispatchMcpSourceCounts } from '../src/lib/dispatch-mcp-summary.mjs';

const counts = [{ _id: 'POSTED', count: 17 }, { _id: 'ALREADY_RECORDED', count: 20 }, { _id: 'REVIEW_REQUIRED', count: 9, held: 9, erpHeld: 6, tallyMissing: 3 }, { _id: 'ERROR', count: 2 }, { _id: 'VERIFICATION_REQUIRED', count: 1 }, { _id: 'READY_TO_POST', count: 4 }];
const db = { collection: () => ({ aggregate: () => ({ toArray: async () => counts }) }) };
const transaction = (id, extra = {}) => ({ id, dispatchDate: '2026-10-31', dispatchType: 'Delivery Note', challanNo: '1640', dnNo: 'POPL/1273/26-27', jobCardNo: 1118, partyName: 'RAMSONS INDUSTRIES', itemName: 'PREMIUM BOTTLE BOX', dispatchQty: '840', ...extra });

test('saved counts explicitly distinguish posted, pending, failed, blocked and existing-ERP rows', () => {
  const result = dispatchMcpSourceCounts(counts);
  assert.equal(result.posted, 17);
  assert.equal(result.alreadyRecorded, 20);
  assert.equal(result.pending, 16);
  assert.equal(result.failed, 2);
  assert.equal(result.blocked, 9);
  assert.equal(result.duplicateRowsSkipped, 20);
});
test('global summary needs no job and returns live ERP totals separately from application counts', async () => {
  let request;
  const result = await dispatchMcpPostingSummary(db, {}, async (filters, options) => { request = { filters, options }; return [transaction(1), transaction(2, { dnNo: 'POPL/2/26-27' })]; });
  assert.equal(result.source.posted, 17);
  assert.equal(result.erp.status, 'available');
  assert.equal(result.erp.totalTransactions, 2);
  assert.equal(result.erp.possibleDuplicateGroups, 0);
  assert.equal(request.filters.fromDate, '2026-04-01');
  assert.ok(request.options.signal instanceof AbortSignal);
});
test('ERP failure retains saved counts and returns unknown live count rather than zero', async () => {
  const result = await dispatchMcpPostingSummary(db, {}, async () => { throw Object.assign(Error('Timeout'), { code: 'DISPATCH_TIMEOUT' }); });
  assert.equal(result.source.status, 'available');
  assert.equal(result.source.posted, 17);
  assert.equal(result.erp.status, 'unavailable');
  assert.equal(result.erp.totalTransactions, null);
  assert.equal(result.erp.reasonCode, 'DISPATCH_TIMEOUT');
});
test('database failure still returns live ERP counts', async () => {
  const unavailable = { collection: () => ({ aggregate: () => ({ toArray: async () => { throw Error('DB offline'); } }) }) };
  const result = await dispatchMcpPostingSummary(unavailable, {}, async () => [transaction(1)]);
  assert.equal(result.source.status, 'unavailable');
  assert.equal(result.erp.totalTransactions, 1);
});
test('partial ERP job matches are filtered and duplicate-like records are labelled only as candidates', async () => {
  const result = await dispatchMcpPostingSummary(db, { job: '1118', from: '2026-10-01', to: '2026-10-31', buyer: 'RAMSONS' }, async () => [transaction(1), transaction(2), transaction(3, { jobCardNo: 11180 }), transaction(4, { dispatchDate: '2026-09-30' })]);
  assert.equal(result.erp.totalTransactions, 2);
  assert.equal(result.erp.possibleDuplicateGroups, 1);
  assert.deepEqual(result.erp.possibleDuplicateTransactionIds, [[1, 2]]);
});
