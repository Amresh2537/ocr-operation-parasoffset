import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { assertManualDispatchNotRecorded } from '../src/lib/dispatch-manual-submit.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';

const base = { challanNo: '2450', jobCardNo: 1668, jobCardId: 1769, dispatchOrderId: 2225,
  itemName: 'CLINICAL METHODS IN PEDIATRICS, 6/E, 4TH REPRINT', dispatchQty: '2400', effectiveQty: '2400' };
const dn = { ...base, id: 4551, dispatchType: 'Delivery Note', dnNo: 'POPL/1581/26-27', invoiceNo: '', partyName: 'CBS PUBLISHERS' };
const invoice = { ...base, id: 4553, dispatchType: 'Invoice', invoiceNo: '2901/2026-27', dnNo: '', partyName: 'CBS PUBLISHERS & DISTRIBUTORS PVT. LTD., DELHI' };

test('manual approval cannot double-count an invoice and DN in either posting order, despite different party labels', () => {
  for (const [payload, existing] of [[invoice, dn], [dn, invoice], [invoice, invoice], [dn, dn]])
    assert.throws(() => assertManualDispatchNotRecorded([payload], [existing]), error => error.code === 'MANUAL_DUPLICATE_DISPATCH');
  assert.throws(() => assertManualDispatchNotRecorded([{ ...invoice, dispatchQty: '2300' }], [dn]), /counted once/);
  assert.throws(() => assertManualDispatchNotRecorded([invoice], [{ ...invoice, challanNo: 'OTHER' }]), /cannot dispatch it again/);
  for (const changes of [{ effectiveQty: '2,400' }, { effectiveQty: undefined, dispatchQty: undefined }, { effectiveQty: 'unknown' }])
    assert.throws(() => assertManualDispatchNotRecorded([invoice], [{ ...dn, ...changes }]), /counted once/);
});

test('different deliveries and products remain separate; zero-physical billing adds no second delivery', () => {
  for (const existing of [{ ...dn, challanNo: '2439', dnNo: 'POPL/1577/26-27' },
    { ...dn, itemName: 'ANOTHER BOOK' }, { ...dn, jobCardNo: 1669 }, { ...dn, jobCardId: 1770 },
    { ...dn, dispatchType: 'Only for Invoice', effectiveQty: '0' }])
    assert.doesNotThrow(() => assertManualDispatchNotRecorded([invoice], [existing]));
  assert.doesNotThrow(() => assertManualDispatchNotRecorded([{ ...invoice, dispatchType: 'Only for Invoice', effectiveQty: '0' }], [dn]));
});

test('CBS mismatched invoice/DN quantity is blocked before write intent; allocation locks are released', async () => {
  const row = { _id: new ObjectId(), companyKey: 'paras', voucherGuid: 'cbs2901', sourcePresent: true,
    version: 1, processingState: 'REVIEW_REQUIRED', voucherNumber: invoice.invoiceNo, voucherTypeName: 'GST SALE',
    voucherDate: '2026-12-18', challanNo: '2450', jobReference: '1668', serialReference: '3169',
    partyName: invoice.partyName, itemName: 'PRINTED BOOKS', description: base.itemName, quantity: 2399 };
  const db = memorySaveDb({ dispatch_lines: [row], dispatch_documents: [{ companyKey: row.companyKey, voucherGuid: row.voucherGuid }] });
  let writes = 0;
  const app = await applicationModule('src/lib/dispatch-processing.js', {
    findFmsEntries: async () => [{ id: 18957, jobNo: 1668, jobCardId: 1769, serialNumber: 3169,
      partyName: 'CBS PUBLISHERS', itemName: base.itemName, qty: 7700, date: '01/12/2026' }],
    listDispatchOrders: async () => [{ id: 2225, jobCardNo: 1668, jobCardId: 1769, partyName: 'CBS PUBLISHERS', itemName: base.itemName, orderQty: 7700, pendingQty: 5300 }],
    dispatchWritesEnabled: () => true,
    listDispatchTransactions: async query => [dn].filter(tx => Object.entries(query).every(([key,value]) => String(tx[key]) === String(value))),
    recordManualDispatchPayloads: async () => { writes++; assert.fail('Must not send a duplicate'); },
    readDispatchItemBalance: async () => ({ dispatchedQty: 2400, pendingQty: 5300 }),
    appendDispatchAudit: async () => assert.fail('No write approval should be persisted'),
  }, new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));
  await assert.rejects(app.submitManualDispatchLine(db, row._id, { version: 1 }, { type: 'user', userId: 'reviewer' }),
    error => error.status === 409 && /quantity/.test(error.message));
  assert.equal(writes, 0);
  assert.equal(row.processingState, 'REVIEW_REQUIRED');
  assert.equal(row.attemptId, undefined);
  assert.equal(db.state.dispatch_order_locks.length, 0);
  assert.equal(db.state.dispatch_documents[0].writeLock, undefined);
});
