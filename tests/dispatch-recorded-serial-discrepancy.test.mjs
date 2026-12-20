import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { evaluateDispatchRules } from '../src/lib/dispatch-rules.mjs';
import { needsDispatchReview } from '../src/lib/dispatch-pipeline.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';

// Bill 1804 was held by today's FMS serial before its historical invoice was checked.
const source = { voucherNumber: '1804/2026-27', voucherTypeName: 'GST SALE', voucherDate: '2026-09-14',
  challanNo: '1106', partyName: 'COMNET PUBLISHERS PVT. LTD.', itemName: 'PRINTED MAGAZINE',
  description: 'AUTO X MAGAZINE SEPT 2026\n1. Sales = 700\n2. Note for Sales = 685\nS.No 2119, Job:- 1016',
  quantity: 1385, jobReference: '1016', serialReference: '2119' };
const tx = { id: 3023, invoiceNo: source.voucherNumber, challanNo: '1804', dispatchDate: source.voucherDate,
  jobCardNo: 1016, jobCardId: 1100, dispatchOrderId: 1747, partyName: source.partyName,
  itemName: 'AUTO X MAGAZINE SEPT 2026', dispatchQty: '1385', effectiveQty: '1385',
  rate: '0', jobValue: '0', dispatchType: 'Invoice', isAdhoc: false };
const order = { id: 1747, jobCardNo: 1016, jobCardId: 1100, partyName: source.partyName,
  itemName: tx.itemName, orderQty: '1385', dispatchQty: '1385', pendingQty: '0' };
const entry = { id: 14885, jobNo: 1016, serialNumber: 2137, jobCardId: 1100,
  date: '05/09/2026', partyName: source.partyName, itemName: tx.itemName, qty: '1385' };
const evaluate = (changes = {}) => evaluateDispatchRules({ source, orders: [order], jobEntries: [entry],
  transactions: [tx], strictDocument: true, ...changes });

test('bill 1804 is already recorded despite historical serial/challan differences and zero pending', () => {
  const result = evaluate();
  assert.equal(result.outcome, 'ALREADY_RECORDED');
  assert.equal(result.existingTransaction.id, 3023);
  assert.equal(result.duplicate, true);
  assert.deepEqual(result.payloads, []);
  assert.deepEqual(result.flags.map(flag => flag.code), ['recorded_invoice_serial_discrepancy',
    'existing_challan_number_difference', 'recorded_invoice_billing_discrepancy']);
  assert.ok(result.flags.every(flag => flag.severity === 'visibility'));
  assert.equal(source.serialReference, '2119');
  assert.equal(source.challanNo, '1106');
});

test('a serial discrepancy cannot authorize a new write or hide mismatched/ambiguous historical evidence', () => {
  for (const changes of [{ invoiceNo: '1805/2026-27' }, { partyName: 'Other buyer' }, { itemName: 'OTHER MAGAZINE' },
    { dispatchQty: '1384' }, { effectiveQty: '0' }, { jobCardNo: 1017 }, { jobCardId: 999 },
    { dispatchOrderId: 999 }, { dispatchDate: '2026-09-15' }, { dispatchType: 'Delivery Note' }, { id: undefined }]) {
    const result = evaluate({ transactions: [{ ...tx, ...changes }] });
    assert.equal(result.outcome, 'REVIEW_REQUIRED', JSON.stringify(changes));
    assert.deepEqual(result.payloads, []);
  }
  for (const changes of [{ transactions: [] }, { transactions: [tx, { ...tx, id: 3024 }] },
    { source: { ...source, linkedDnNos: 'POPL/OTHER/26-27' } },
    { source: { ...source, description: 'OTHER MAGAZINE\nS.No 2119, Job:- 1016' } }]) {
    assert.notEqual(evaluate(changes).outcome, 'ALREADY_RECORDED', JSON.stringify(changes));
  }
});

test('saved invoices are recognized before current FMS, open-order and pending checks for future invoices too', () => {
  for (const changes of [{ jobEntries: [] }, { orders: [] }, { orders: [], jobEntries: [] },
    { jobEntries: [{ ...entry, date: '05/09/2025' }] },
    { jobEntries: [entry, { ...entry, id: 14886, serialNumber: 2138 }] },
    { source: { ...source, serialReference: '', description: tx.itemName } },
    { source: { ...source, jobReference: '', serialReference: '', description: tx.itemName }, jobEntries: [], orders: [] },
    { transactions: [{ ...tx, challanNo: source.challanNo }] },
    { source: { ...source, voucherNumber: '9999/2026-27' }, transactions: [{ ...tx, id: 9000, invoiceNo: '9999/2026-27' }] }]) {
    const result = evaluate(changes);
    assert.equal(result.outcome, 'ALREADY_RECORDED', JSON.stringify(changes));
    assert.deepEqual(result.payloads, []);
    assert.ok(result.flags.every(flag => flag.severity === 'visibility'));
  }
});

test('saved linked invoices leave pending work only when the referenced DN matches', () => {
  const linked = { ...source, linkedDnNos: 'POPL/77/26-27' };
  const invoice = { ...tx, dispatchType: 'Only for Invoice', effectiveQty: '0', dnNo: linked.linkedDnNos };
  assert.equal(evaluate({ source: linked, transactions: [invoice] }).outcome, 'ALREADY_RECORDED');
  for (const changes of [{ dnNo: 'POPL/78/26-27' }, { effectiveQty: '1385' }, { dispatchType: 'Delivery Note' }])
    assert.notEqual(evaluate({ source: linked, transactions: [{ ...invoice, ...changes }] }).outcome, 'ALREADY_RECORDED');
});

test('recheck persists the existing ERP transaction and removes bill 1804 from pending without posting', async () => {
  const row = { ...source, _id: new ObjectId(), companyKey: 'paras', voucherGuid: 'bill1804', sourcePresent: true,
    processingState: 'REVIEW_REQUIRED', quantityRole: 'physical_item', version: 1, syncMode: 'LIVE', reportOnly: false };
  const db = memorySaveDb({ dispatch_lines: [row] });
  let writes = 0;
  let lookups = 0;
  const { evaluateDispatchLine } = await applicationModule('src/lib/dispatch-processing.js', {
    listDispatchTransactions: async filters => filters.invoiceNo === source.voucherNumber ? [tx] : [],
    getDispatchTransaction: async () => null,
    lookupCandidatesForLine: async () => { lookups++; return { orders: [order], jobEntries: [entry], jobCards: [] }; },
    getClientAliases: async () => ({ aliases: [source.partyName] }),
    appendDispatchAudit: async () => {},
    recordDispatchPayloads: async () => { writes++; assert.fail('Existing invoice must not post'); },
    dispatchWritesEnabled: () => true,
  }, new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));
  const result = await evaluateDispatchLine(db, row._id, { autoPost: true, strictDocument: true });
  assert.equal(result.processingState, 'ALREADY_RECORDED');
  assert.equal(row.processingState, 'ALREADY_RECORDED');
  assert.equal(result.erpTransactionId, 3023);
  assert.equal(result.postingStatus.state, 'RECORDED');
  assert.equal(needsDispatchReview(result), false);
  assert.equal(result.serialReference, '2119');
  assert.equal(result.existingDispatch.challanNo, '1804');
  assert.equal(writes, 0);
  assert.equal(lookups, 0, 'Verified historical invoice must not depend on current FMS availability');
});
