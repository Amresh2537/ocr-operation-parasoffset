import test from 'node:test';
import assert from 'node:assert/strict';
import { planInvoiceBilling, allocatePairedInvoiceValues } from '../src/lib/dispatch-invoice-billing.mjs';
import { ObjectId } from 'mongodb';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { evaluateDispatchRules } from '../src/lib/dispatch-rules.mjs';
const item = (extra = {}) => ({ _id: 'main', companyKey: 'paras', voucherGuid: 'v', voucherNumber: 'INV/1', voucherDate: '2026-08-01',
  voucherTypeName: 'GST SALE', partyName: 'Buyer', jobReference: '29', itemName: 'Printed books', quantity: 1019, amount: '170325.85',
  linkedDnNos: 'DN/1, DN/2', processingState: 'REVIEW_REQUIRED', ...extra });
test('all linked invoices use their own printed amounts and include unambiguous packing without adding physical quantities', () => {
  const main = item(), wrap = item({ _id: 'wrap', itemName: 'Shrink Wrap', quantity: 1019, amount: '2038.00' }), carton = item({ _id: 'carton', itemName: 'CARTON', quantity: 43, amount: '2365.00' });
  const plan = planInvoiceBilling([main, wrap, carton]);
  assert.equal(plan.items.length, 1); assert.equal(plan.charges.length, 2);
  assert.equal(plan.items[0].billing.jobValue, '174728.85');
  assert.equal(plan.items[0].billing.additionalPhysicalQuantity, 0);
  assert.equal(main.amount, '170325.85'); assert.equal(wrap.quantity, 1019);
  assert.equal(planInvoiceBilling([item({ amount: '0.10' }), item({ _id: 'wrap', itemName: 'Shrink Wrap', amount: '0.20' })]).items[0].billing.jobValue, '0.30');
});
test('ambiguous product/charge allocations, conflicting JOBs and absent monetary evidence remain held', () => {
  const packing = item({ _id: 'packing', itemName: 'CARTON', amount: '20' });
  assert.throws(() => planInvoiceBilling([item(), item({ _id: 'second', itemName: 'Another book' }), packing]), /explicit billing allocation/);
  assert.throws(() => planInvoiceBilling([item(), { ...packing, jobReference: '30' }]), /different JOB/);
  assert.throws(() => planInvoiceBilling([item({ amount: null })]), /printed/);
  assert.throws(() => planInvoiceBilling([item({ invoiceBilling: { jobValue: '1' } })]), /differs/);
  assert.throws(() => planInvoiceBilling([item({ amount: '170325.856' })]), /precision/);
});
test('previous writes, cancelled sources, standalone invoices and lone carton products are not remapped', () => {
  for (const state of ['POSTED', 'ALREADY_RECORDED', 'VERIFICATION_REQUIRED', 'SOURCE_CANCELLED']) assert.equal(planInvoiceBilling([item({ processingState: state })]), null);
  assert.equal(planInvoiceBilling([item({ attemptId: 'previous-write' })]), null);
  assert.equal(planInvoiceBilling([item({ linkedDnNos: '' })]), null);
  assert.equal(planInvoiceBilling([item({ itemName: 'CARTON' })]), null);
});
test('multiple physical items without shared charges keep their individual billing values', () => {
  const plan = planInvoiceBilling([item({ amount: '50.00' }), item({ _id: 'second', itemName: 'Another book', amount: '75.25' })]);
  assert.deepEqual(plan.items.map(i => i.billing.jobValue), ['50.00', '75.25']);
});

test('job work invoice counts 4050 pieces once and includes graining and bundles in 2154 value', () => {
  for (const linkedDnNos of ['', 'DN/2745']) {
    const rows = [
      item({ itemName: 'PRINTING CHARGES FOR :- JOB WORK', quantity: 4050, amount: '1539', linkedDnNos }),
      item({ _id: 'graining', itemName: 'GRANING CHARGES', quantity: 4050, amount: '567', linkedDnNos }),
      item({ _id: 'bundle', itemName: 'Bundle', quantity: 8, amount: '48', linkedDnNos }),
    ];
    const plan = planInvoiceBilling(rows);
    assert.equal(plan.items.length, 1);
    assert.equal(plan.items[0].row.quantity, 4050);
    assert.equal(plan.items[0].billing.jobValue, '2154.00');
    assert.equal(plan.items[0].billing.additionalPhysicalQuantity, linkedDnNos ? 0 : 4050);
    assert.deepEqual(plan.items[0].billing.includedChargeIds, ['graining', 'bundle']);
    assert.deepEqual(rows.map(row => row.quantity), [4050, 4050, 8], 'source quantities stay intact');
  }
});

test('multiple products allocate each charge once using JOB and item serial, never equal quantities', () => {
  const first = item({ serialReference: '101', amount: '100' });
  const second = item({ _id: 'second', serialReference: '102', amount: '200' });
  const charge = item({ _id: 'charge', itemName: 'Graining charges', serialReference: '102', amount: '20' });
  const plan = planInvoiceBilling([first, second, charge]);
  assert.deepEqual(plan.items.map(i => i.billing.jobValue), ['100.00', '220.00']);
  assert.deepEqual(plan.items.map(i => i.billing.includedChargeIds), [[], ['charge']]);
  assert.throws(() => planInvoiceBilling([first, second, { ...charge, serialReference: '' }]), /explicit billing allocation/);
  assert.throws(() => planInvoiceBilling([first, second, { ...charge, serialReference: '103' }]), /different JOB/);
  assert.throws(() => planInvoiceBilling([first, second, { ...charge, billingIncludedInLineId: first._id }]), /different JOB/);
});

test('direct invoices without charges and delivery notes retain existing behavior', () => {
  assert.equal(planInvoiceBilling([item({ linkedDnNos: '' }), item({ _id: 'second', linkedDnNos: '' })]), null);
  assert.equal(planInvoiceBilling([item({ voucherTypeName: 'Delivery Challan' }), item({ _id: 'charge', itemName: 'Bundle', voucherTypeName: 'Delivery Challan' })]), null);
  assert.throws(() => planInvoiceBilling([item(), item({ _id: 'second', linkedDnNos: '' })]), /linked DN/);
  assert.throws(() => planInvoiceBilling([item(), item({ _id: 'charge', itemName: 'Bundle', voucherGuid: 'other' })]), /source identity/);
});

test('prepared job-work values reach real dispatch payloads and linked billing still requires DN verification', () => {
  const order = { id: 1, jobCardNo: 29, partyName: 'Buyer', itemName: 'Job work', orderQty: '10000', pendingQty: '10000' };
  for (const linkedDnNos of ['', 'DN/1']) {
    const main = item({ itemName: 'Job work', quantity: 4050, rate: '0.38', amount: '1539', linkedDnNos });
    const plan = planInvoiceBilling([main,
      item({ _id: 'graining', itemName: 'Graining charges', amount: '567', linkedDnNos }),
      item({ _id: 'bundle', itemName: 'Bundle', quantity: 8, amount: '48', linkedDnNos }),
    ]);
    const source = { ...main, invoiceBilling: plan.items[0].billing };
    const result = evaluateDispatchRules({ source, orders: [order], linkedDnQuantityVerified: Boolean(linkedDnNos) });
    assert.equal(result.outcome, 'READY_TO_POST');
    assert.equal(result.payloads.length, 1);
    assert.equal(result.payloads[0].jobValue, '2154.00');
    assert.equal(result.payloads[0].dispatchQty, '4050');
    assert.equal(result.payloads[0].effectiveQty, linkedDnNos ? '0' : '4050');
    if (linkedDnNos) {
      const unverified = evaluateDispatchRules({ source, orders: [order], localConflicts: [{ kind: 'DN_PENDING' }] });
      assert.equal(unverified.outcome, 'REVIEW_REQUIRED');
    }
  }
});

test('paired splits preserve one printed total and allocate currency remainders exactly', () => {
  const payloads = [{ dispatchQty: '1', jobValue: '100' }, { dispatchQty: '2', jobValue: '100' }];
  const values = allocatePairedInvoiceValues([{ quantity: 3, amount: '100', proposedPayloads: payloads }]);
  assert.deepEqual(payloads.map(payload => values.get(payload)), ['33.33', '66.67']);
  const decimal = [{ dispatchQty: '0.1' }, { dispatchQty: '0.2' }];
  const fractional = allocatePairedInvoiceValues([{ quantity: '0.3', amount: '0.05', proposedPayloads: decimal }]);
  assert.deepEqual(decimal.map(payload => fractional.get(payload)), ['0.02', '0.03']);
});

test('paired billing includes verified charges and does not multiply the line total across splits', () => {
  const payloads = [{ dispatchQty: '1' }, { dispatchQty: '1' }, { dispatchQty: '1' }];
  const values = allocatePairedInvoiceValues([{ quantity: 3, amount: '90', invoiceBilling: { jobValue: '100.01' }, proposedPayloads: payloads }], { charges: [{ amount: '10.01' }] });
  assert.deepEqual(payloads.map(payload => values.get(payload)), ['33.34', '33.34', '33.33']);
});

test('paired billing refuses incomplete quantities and unverified monetary precision before a delivery write', () => {
  assert.throws(() => allocatePairedInvoiceValues([{ quantity: 3, amount: '100', proposedPayloads: [{ dispatchQty: '1' }, { dispatchQty: '1' }] }]), /split quantities/);
  assert.throws(() => allocatePairedInvoiceValues([{ quantity: 1, amount: '0.001', proposedPayloads: [{ dispatchQty: '1' }] }]), /precision/);
  assert.throws(() => allocatePairedInvoiceValues([{ quantity: 1, proposedPayloads: [{ dispatchQty: '1' }] }]), /printed/);
  assert.throws(() => allocatePairedInvoiceValues([{ quantity: 1, amount: '100', invoiceBilling: { jobValue: '90' }, proposedPayloads: [{ dispatchQty: '1' }] }]), /printed item value/);
  assert.throws(() => allocatePairedInvoiceValues([{ quantity: 1, amount: '100', invoiceBilling: { jobValue: '110' }, proposedPayloads: [{ dispatchQty: '1' }] }], { charges: [{ amount: '20' }] }), /printed items and charges/);
});

test('application preparation persists source-derived billing once and preserves original quantities on retry', async () => {
  const rows = [item({ _id: new ObjectId(), sourceLineIndex: 0 }), item({ _id: new ObjectId(), sourceLineIndex: 1, itemName: 'Shrink Wrap', amount: '2038.00' })]
    .map(row => ({ ...row, sourcePresent: true, version: 1, attemptId: null, erpTransactionId: null, sourceOriginal: { quantity: row.quantity, amount: row.amount } }));
  const db = memorySaveDb({ dispatch_lines: rows, dispatch_documents: [{ _id: new ObjectId(), companyKey: 'paras', voucherGuid: 'v', lines: rows.map(row => ({ itemName: row.itemName, quantity: row.quantity })) }] });
  let sessions = 0;
  db.client = { startSession: () => { sessions++; return { withTransaction: async action => action(), endSession: async () => {} }; } };
  const { prepareAutomaticInvoiceBilling } = await applicationModule('src/lib/dispatch-invoice-billing.js', {}, new Set());
  const first = await prepareAutomaticInvoiceBilling(db, rows, { type: 'automatic-invoice-billing' });
  assert.equal(first[0].invoiceBilling.jobValue, '172363.85');
  assert.equal(first[1].quantityRole, 'charge_only');
  assert.equal(first[1].quantity, 1019);
  assert.deepEqual(first[0].sourceOriginal, rows[0].sourceOriginal);
  const next = await prepareAutomaticInvoiceBilling(db, first, { type: 'automatic-invoice-billing' });
  assert.equal(next[0].version, first[0].version);
  assert.equal(sessions, 1, 'unchanged source must not repeat preparation writes');
});

test('application preparation persists each charge against its own product and is stable on retry', async () => {
  const rows = [
    item({ _id: new ObjectId(), serialReference: '101', amount: '100' }),
    item({ _id: new ObjectId(), serialReference: '102', amount: '200' }),
    item({ _id: new ObjectId(), serialReference: '102', itemName: 'Bundle', quantity: 8, amount: '48' }),
  ].map((row, index) => ({ ...row, sourceLineIndex: index, sourcePresent: true, version: 1, attemptId: null, erpTransactionId: null }));
  const db = memorySaveDb({ dispatch_lines: rows, dispatch_documents: [{ _id: new ObjectId(), companyKey: 'paras', voucherGuid: 'v', lines: rows.map(row => ({ itemName: row.itemName, quantity: row.quantity })) }] });
  let sessions = 0;
  db.client = { startSession: () => { sessions++; return { withTransaction: async action => action(), endSession: async () => {} }; } };
  const { prepareAutomaticInvoiceBilling } = await applicationModule('src/lib/dispatch-invoice-billing.js', {}, new Set());
  const first = await prepareAutomaticInvoiceBilling(db, rows, { type: 'automatic-invoice-billing' });
  assert.deepEqual(first.slice(0, 2).map(row => row.invoiceBilling.jobValue), ['100.00', '248.00']);
  assert.equal(String(first[2].billingIncludedInLineId), String(first[1]._id));
  assert.deepEqual(first[2].proposedPayloads, []);
  await prepareAutomaticInvoiceBilling(db, first, { type: 'automatic-invoice-billing' });
  assert.equal(sessions, 1);
});

test('billing preparation refreshes the charge breakdown and delivery mode even when the total stays the same', async () => {
  const rows = [item({ _id: new ObjectId(), sourceLineIndex: 0, amount: '100', linkedDnNos: '' }),
    item({ _id: new ObjectId(), sourceLineIndex: 1, itemName: 'Bundle', amount: '20', linkedDnNos: '' })]
    .map(row => ({ ...row, sourcePresent: true, version: 1, attemptId: null, erpTransactionId: null }));
  const db = memorySaveDb({ dispatch_lines: rows, dispatch_documents: [{ _id: new ObjectId(), companyKey: 'paras', voucherGuid: 'v', lines: rows.map(row => ({ itemName: row.itemName })) }] });
  db.client = { startSession: () => ({ withTransaction: async action => action(), endSession: async () => {} }) };
  const { prepareAutomaticInvoiceBilling } = await applicationModule('src/lib/dispatch-invoice-billing.js', {}, new Set());
  await prepareAutomaticInvoiceBilling(db, rows, { type: 'user' });
  rows[0].amount = '90'; rows[1].amount = '30';
  rows[0].linkedDnNos = 'DN/1';
  rows[0].processingState = 'READY_TO_POST';
  rows[0].proposedPayloads = [{ jobValue: '120.00', effectiveQty: '1019' }];
  const refreshed = await prepareAutomaticInvoiceBilling(db, rows, { type: 'user' });
  assert.equal(refreshed[0].invoiceBilling.jobValue, '120.00');
  assert.equal(refreshed[0].invoiceBilling.printingValue, '90.00');
  assert.equal(refreshed[0].invoiceBilling.packingValue, '30.00');
  assert.equal(refreshed[0].invoiceBilling.additionalPhysicalQuantity, 0);
  assert.equal(refreshed[0].invoiceBilling.mode, 'verified-linked-delivery-value-only');
  assert.equal(refreshed[0].processingState, 'UNPROCESSED');
  assert.deepEqual(refreshed[0].proposedPayloads, []);
});

test('preparation never adopts a later concurrent edit as the reviewed version', async () => {
  const rows = [item({ _id: new ObjectId(), sourceLineIndex: 0 }),
    item({ _id: new ObjectId(), sourceLineIndex: 1, itemName: 'Bundle', amount: '20' })]
    .map(row => ({ ...row, sourcePresent: true, version: 1, attemptId: null, erpTransactionId: null }));
  const db = memorySaveDb({ dispatch_lines: rows, dispatch_documents: [{ _id: new ObjectId(), companyKey: 'paras', voucherGuid: 'v', lines: rows.map(row => ({ itemName: row.itemName })) }] });
  db.client = { startSession: () => ({ withTransaction: async action => {
    await action();
    rows[0].version++; rows[0].quantity = 5000;
  }, endSession: async () => {} }) };
  const { prepareAutomaticInvoiceBilling } = await applicationModule('src/lib/dispatch-invoice-billing.js', {}, new Set());
  // Actual Mongo reads return separate documents rather than sharing objects
  // with a concurrent writer, so obtain that snapshot through the test DB.
  const snapshot = await db.collection('dispatch_lines').find({}).toArray();
  const prepared = await prepareAutomaticInvoiceBilling(db, snapshot, { type: 'user' });
  assert.equal(prepared[0].version, 2);
  assert.equal(prepared[0].quantity, 1019);
  assert.equal(rows[0].version, 3);
  assert.equal(rows[0].quantity, 5000);
});
