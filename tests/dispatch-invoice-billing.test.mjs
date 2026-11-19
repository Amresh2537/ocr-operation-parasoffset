import test from 'node:test';
import assert from 'node:assert/strict';
import { planInvoiceBilling } from '../src/lib/dispatch-invoice-billing.mjs';
import { ObjectId } from 'mongodb';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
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
