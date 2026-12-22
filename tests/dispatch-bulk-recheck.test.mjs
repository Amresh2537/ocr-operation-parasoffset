import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRecheckPlan, recheckSkipReason, currentRecheckResults, installRecheckReadOnlyHttpGuard } from '../scripts/lib/dispatch-recheck-plan.mjs';

const row = (id, values = {}) => ({ _id: id, companyKey: 'company', voucherGuid: id, voucherNumber: id,
  voucherTypeName: 'GST SALE', voucherDate: '2026-12-01', sourcePresent: true,
  processingState: 'REVIEW_REQUIRED', sourceFingerprint: 'original', sourceAlterId: 1, ...values });

test('bulk recheck scopes every eligible voucher and completes delivery phase before invoices', () => {
  const plan = buildRecheckPlan([row('invoice'), row('dn', { voucherTypeName: 'Delivery Challan', voucherDate: '2026-12-20' }),
    row('sibling', { voucherGuid: 'invoice' }), row('unknown', { quantityRole: 'accounting_only' })]);
  assert.deepEqual(plan.queue.map(item => item.voucherGuid), ['dn', 'invoice', 'unknown']);
  assert.equal(plan.queue[1].lines.length, 2);
});

test('bulk recheck never reopens completed, uncertain, changed, cancelled or previously attempted work', () => {
  const states = ['POSTED', 'ALREADY_RECORDED', 'POSTING', 'VERIFICATION_REQUIRED', 'SOURCE_CHANGED_AFTER_POST', 'SOURCE_CANCELLED'];
  for (const state of states) assert.ok(recheckSkipReason(row(state, { processingState: state })));
  for (const values of [{ attemptId: 'prior' }, { erpTransactionId: 3 }, { sourcePresent: false }, { quantityRole: 'charge_only' }])
    assert.ok(recheckSkipReason(row('item', values)));
  assert.equal(recheckSkipReason(row('item', { sourceFingerprint: 'new' }), row('item')), 'SOURCE_CHANGED_SINCE_RECHECK_STARTED');
  assert.equal(recheckSkipReason(row('item', { sourceAlterId: 2 }), row('item')), 'SOURCE_CHANGED_SINCE_RECHECK_STARTED');
});

test('resuming after a code update never counts old-code or unversioned results as current checks', () => {
  const results = [{ voucherGuid: 'old', codeRevision: 'before' }, { voucherGuid: 'legacy' },
    { voucherGuid: 'current', codeRevision: 'after' }];
  assert.deepEqual(currentRecheckResults(results, 'after').map(row => row.voucherGuid), ['current']);
});

test('recheck HTTP guard blocks writes before transport while allowing reads', async () => {
  const previous = globalThis.fetch;
  let reads = 0;
  globalThis.fetch = async () => { reads++; return 'ok'; };
  const guard = installRecheckReadOnlyHttpGuard();
  try {
    for (const method of ['POST', 'PATCH', 'DELETE', 'PUT']) await assert.rejects(fetch('https://example.test', { method }), /blocks ERP/);
    await assert.rejects(fetch(new Request('https://example.test', { method: 'POST' })), /blocks ERP/);
    assert.equal(await fetch('https://example.test'), 'ok');
    assert.equal(reads, 1);
    assert.equal(guard.stats.blockedWriteRequests, 5);
  } finally { guard.restore(); globalThis.fetch = previous; }
});
