import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { evaluateDispatchRules, dispatchMatchSuggestion } from '../src/lib/dispatch-rules.mjs';
import { needsDispatchReview } from '../src/lib/dispatch-pipeline.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';

const source = { voucherTypeName: 'GST SALE', voucherNumber: '772/2026-27', challanNo: '110', quantity: 3120,
  voucherDate: '2026-06-24', partyName: 'SWASTIK GALLARY', itemName: 'PRINTED BOX', description: 'KING QUEEN TOP + BOTTOM' };
const transaction = { id: 44, invoiceNo: '772/2026-27', challanNo: '110', dispatchQty: '3,120', itemName: 'KING QUEEN',
  partyName: 'SWASTIK CREATIONS', jobCardNo: 900, dispatchDate: '2026-06-25' };
const order = { id: 12, jobCardNo: 900, itemName: 'KING QUEEN', partyName: 'SWASTIK GALLARY', pendingQty: '0', orderQty: '3120' };
const entry = { jobNo: 900, itemName: 'KING QUEEN', serialNumber: 101 };

test('invoice 772 / challan 110 / 3120 is resolved without a job or serial, despite incorrect ERP date', () => {
  const result = evaluateDispatchRules({ source, transactions: [transaction] });
  assert.equal(result.outcome, 'ALREADY_RECORDED');
  assert.equal(result.existingTransaction.id, 44);
  assert.ok(result.flags.some(flag => flag.code === 'party_name_mismatch' && flag.severity === 'visibility'));
  assert.equal(result.payloads.length, 0);
  assert.ok(result.flags.some(flag => flag.code === 'chalan_date_mismatch' && flag.severity === 'visibility'));
  assert.equal(needsDispatchReview({ processingState: result.outcome, flags: result.flags }), false);
});

test('another invoice, FY, quantity, item or explicit job cannot be hidden by this duplicate', () => {
  for (const changes of [{ invoiceNo: '773/2026-27' }, { invoiceNo: '772/2025-26' }, { challanNo: '111' },
    { dispatchQty: '3000' }, { itemName: 'OTHER PRODUCT' }]) {
    assert.notEqual(evaluateDispatchRules({ source, transactions: [{ ...transaction, ...changes }] }).outcome, 'ALREADY_RECORDED');
  }
  assert.notEqual(evaluateDispatchRules({ source: { ...source, jobReference: '901' }, transactions: [transaction] }).outcome, 'ALREADY_RECORDED');
  assert.notEqual(evaluateDispatchRules({ source, transactions: [transaction, { ...transaction, id: 45 }] }).outcome, 'ALREADY_RECORDED');
});

test('missing anchors suggest a unique description match and one FMS serial; ambiguous serials stay blank', () => {
  const result = evaluateDispatchRules({ source, orders: [order, { ...order, id: 13, jobCardNo: 901, itemName: 'DIFFERENT PRODUCT' }] });
  assert.equal(result.matchedOrders[0].jobCardNo, 900);
  assert.equal(result.outcome, 'REVIEW_REQUIRED', 'suggesting must not confirm a missing source job');
  assert.equal(dispatchMatchSuggestion(source, result.matchedOrders, [entry]).serialReference, '101');
  assert.equal(dispatchMatchSuggestion(source, [order], [entry, { ...entry, serialNumber: 102 }]).serialReference, '');
  assert.equal(dispatchMatchSuggestion(source, [order, { ...order, id: 13 }], [entry]), null);
});

let current, transactions = [], filters = [], lookups = 0, fmsReads = 0, writes = 0;
const services = {
  listDispatchTransactions: async query => { filters.push(query); return transactions; },
  getDispatchTransaction: async () => null,
  lookupCandidatesForLine: async () => { lookups++; return { orders: [order], jobCards: [], jobEntries: [] }; },
  findFmsEntries: async ({ jobNo }) => { fmsReads++; assert.equal(jobNo, 900); return [entry]; },
  checkDispatchDuplicate: async () => null,
  appendDispatchAudit: async () => {},
  dispatchWritesEnabled: () => true,
  recordDispatchPayloads: async () => { writes++; throw Error('Unexpected ERP write'); },
};
const overrides = new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']);
const { evaluateDispatchLine } = await applicationModule('src/lib/dispatch-processing.js', services, overrides);
function reset() {
  current = { ...source, _id: new ObjectId(), companyKey: 'paras', voucherGuid: '772', lineIdentity: 'box', sourcePresent: true,
    processingState: 'REVIEW_REQUIRED', version: 1, reportOnly: false, syncMode: 'LIVE' };
  filters = []; lookups = 0; fmsReads = 0; writes = 0;
  return memorySaveDb({ dispatch_lines: [current] });
}

test('existing dispatch bypasses slow order/FMS lookups and cannot post again', async () => {
  const db = reset(); transactions = [transaction];
  const result = await evaluateDispatchLine(db, current._id, { autoPost: true });
  assert.equal(result.processingState, 'ALREADY_RECORDED');
  assert.equal(result.erpTransactionId, 44);
  assert.equal(current.processingState, 'ALREADY_RECORDED');
  assert.equal(lookups, 0); assert.equal(fmsReads, 0); assert.equal(writes, 0);
});

test('new invoice persists a suggestion using only its uniquely matched job FMS read', async () => {
  const db = reset(); transactions = [];
  const result = await evaluateDispatchLine(db, current._id, { autoPost: true });
  assert.equal(result.processingState, 'REVIEW_REQUIRED');
  assert.equal(result.suggestedMatch.jobCardNo, 900);
  assert.equal(result.suggestedMatch.serialReference, '101');
  assert.equal(fmsReads, 1); assert.equal(writes, 0);
});


test('legacy blank challan recovers 110 by exact invoice identity, without claiming Tally supplied it', async () => {
  const db = reset(); current.challanNo = ''; transactions = [transaction];
  const result = await evaluateDispatchLine(db, current._id, { autoPost: true });
  assert.equal(result.processingState, 'ALREADY_RECORDED');
  assert.deepEqual(filters, [{ invoiceNo: '772/2026-27' }]);
  assert.equal(result.existingDispatch.challanNo, '110');
  assert.equal(result.challanNo, '', 'Tally source must retain its original blank');
  assert.equal(lookups, 0); assert.equal(writes, 0);
});

test('a blank challan stays unresolved when invoice history is absent, contradictory or ambiguous', () => {
  for (const transactions of [[], [transaction, { ...transaction, id: 45, challanNo: '111' }],
    [{ ...transaction, invoiceNo: '773/2026-27' }], [{ ...transaction, partyName: 'Other Buyer', itemName: 'PRINTED BOX' }],
    [{ ...transaction, dispatchQty: '100' }], [{ ...transaction, itemName: 'Different Product' }],
    [{ ...transaction, challanNo: '' }]]) {
    const result = evaluateDispatchRules({ source: { ...source, challanNo: '' }, transactions });
    assert.notEqual(result.outcome, 'ALREADY_RECORDED');
  }
});
