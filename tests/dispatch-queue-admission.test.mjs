import test from 'node:test';
import assert from 'node:assert/strict';
import { admitReceivedVouchers, prioritizeReceivedVouchers, queueAdmissionUpdate } from '../src/lib/dispatch-queue-admission.mjs';

const row = (voucherGuid, type = 'Delivery Challan') => ({ companyKey: 'paras', voucherGuid, voucherNumber: voucherGuid, voucherDate: '2026-10-01', voucherTypeName: type });
test('admission preserves the active ERP claim and completed prefix, then adds new DNs before pending invoices', () => {
  const run = { _id: 'auto', runId: 'run', status: 'BUSY', cursor: 1, updatedAt: new Date(), queue: [row('done'), row('claimed'), row('invoice', 'GST SALE')] };
  const result = admitReceivedVouchers(run, [row('done'), row('new-dn'), row('invoice', 'GST SALE')]);
  assert.equal(result.added, 1);
  assert.deepEqual(result.queue.map(x => x.voucherGuid), ['done', 'claimed', 'new-dn', 'invoice']);
  assert.equal(result.queue[1], run.queue[1]);
  const { filter, update } = queueAdmissionUpdate(run, result.queue);
  assert.equal(update.$set.updatedAt, undefined, 'do not extend the ERP claim lease');
  assert.deepEqual(filter.queueRevision, { $exists: false });
  assert.equal(update.$set.queueRevision, 1);
  assert.equal(queueAdmissionUpdate({ ...run, queueRevision: 1 }, result.queue).filter.queueRevision, 1);
});
test('a claimed last voucher and completed/stopped runs cannot be extended while settling', () => {
  for (const status of ['BUSY', 'COMPLETED', 'STOPPED']) assert.equal(admitReceivedVouchers({ status, cursor: 0, queue: [row('last')] }, [row('new')]), null);
});

test('a requested import gets priority without changing an in-flight claim or placing invoices ahead of delivery notes', () => {
  const run = { status: 'BUSY', cursor: 1, queue: [row('done'), row('claimed'), row('old-dn'), row('excel-invoice', 'GST SALE'), row('excel-dn'), row('old-invoice', 'GST SALE')] };
  const queue = prioritizeReceivedVouchers(run, new Set(['claimed', 'excel-dn', 'excel-invoice']));
  assert.deepEqual(queue.map(x => x.voucherGuid), ['done', 'claimed', 'excel-dn', 'old-dn', 'excel-invoice', 'old-invoice']);
  assert.equal(queue[1], run.queue[1]);
  const expanded = admitReceivedVouchers({ ...run, queue }, [row('new-bridge-dn')]);
  assert.equal(expanded.queue[2].voucherGuid, 'excel-dn', 'admitting more source must retain the requested priority');
});
