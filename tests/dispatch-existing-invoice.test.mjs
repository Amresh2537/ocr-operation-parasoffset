import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { evaluateDispatchRules, dispatchMatchSuggestion, existingInvoiceIdentityConflict } from '../src/lib/dispatch-rules.mjs';
import { needsDispatchReview } from '../src/lib/dispatch-pipeline.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';

const source = { voucherTypeName: 'GST SALE', voucherNumber: '772/2026-27', challanNo: '110', quantity: 3120,
  voucherDate: '2026-06-24', partyName: 'SWASTIK GALLARY', itemName: 'PRINTED BOX', description: 'KING QUEEN TOP + BOTTOM' };
const transaction = { id: 44, invoiceNo: '772/2026-27', challanNo: '110', dispatchQty: '3,120', itemName: 'KING QUEEN',
  partyName: 'SWASTIK CREATIONS', jobCardNo: 900, dispatchDate: '2026-06-25' };
const order = { id: 12, jobCardNo: 900, itemName: 'KING QUEEN', partyName: 'SWASTIK GALLARY', pendingQty: '0', orderQty: '3120' };
const entry = { jobNo: 900, itemName: 'KING QUEEN', serialNumber: 101 };

const penguinSource = { voucherTypeName: 'GST SALE', voucherNumber: '1862/2026-27', voucherDate: '2026-09-18',
  challanNo: '1149', jobReference: '921', serialReference: '1956', quantity: 250, rate: 100, amount: 25000,
  partyName: 'Penguin Random House India Pvt. Ltd.', itemName: 'PRINTED BOOKS', description: 'Dreamers Series: THE BOYS WHO CREATED MALGUDI' };
const penguinEntry = { jobNo: 921, serialNumber: 1956, jobCardId: 1001, date: '01/09/2026',
  itemName: 'THE BOYS WHO CREATED MALGUDI', partyName: 'PENGUIN RANDOM HOUSE INDIA PVT. LTD.', qty: 750 };
const penguinOrder = { id: 1766, jobCardNo: 921, jobCardId: 1001, partyName: penguinEntry.partyName, itemName: penguinEntry.itemName, orderQty: 750, pendingQty: 0 };
const penguinTx = { id: 3075, invoiceNo: '1862/2026-27', dnNo: 'POPL/1032/26-27', challanNo: '2',
  jobCardNo: 921, jobCardId: 1001, dispatchOrderId: 1766, dispatchDate: '2026-09-18',
  partyName: penguinEntry.partyName, itemName: penguinEntry.itemName, dispatchQty: 250, effectiveQty: 250, dispatchType: 'Invoice', rate: 100, jobValue: 25000 };
const penguinEvaluation = (tx = penguinTx, changes = {}) => evaluateDispatchRules({
  source: { ...penguinSource, ...changes }, orders: [penguinOrder], jobEntries: [penguinEntry], transactions: [tx], localConflicts: [{ kind: 'SNO_REUSE' }],
});

test('a uniquely verified invoice with matching billing is completed despite a different ERP challan number', () => {
  const result = penguinEvaluation();
  assert.equal(result.outcome, 'ALREADY_RECORDED');
  assert.equal(result.existingTransaction.id, 3075);
  assert.equal(result.duplicate, true);
  assert.deepEqual(result.payloads, []);
  assert.ok(result.flags.every(flag => flag.severity === 'visibility'));
});

test('an existing dispatch with missing or different billing stays recorded with a visible billing note', () => {
  for (const changes of [{ rate: 0, jobValue: 0 }, { rate: 99 }, { jobValue: 24999 }]) {
    const result = penguinEvaluation({ ...penguinTx, ...changes });
    assert.equal(result.outcome, 'ALREADY_RECORDED');
    assert.equal(result.existingTransaction.id, penguinTx.id);
    assert.ok(result.flags.some(flag => flag.code === 'recorded_invoice_billing_discrepancy' && flag.severity === 'visibility'));
    assert.deepEqual(result.payloads, []);
  }
});

test('a challan difference never hides wrong product, party, date, internal card, order or DN', () => {
  for (const changes of [{ itemName: 'ANOTHER BOOK' }, { partyName: 'ANOTHER BUYER' }, { dispatchDate: '2026-06-08' },
    { jobCardId: 999 }, { dispatchOrderId: 999 }, { invoiceNo: '1862/2025-26' }, { dispatchQty: 251 }])
    assert.notEqual(penguinEvaluation({ ...penguinTx, ...changes }).outcome, 'ALREADY_RECORDED', JSON.stringify(changes));
  const serialDifference = penguinEvaluation(penguinTx, { serialReference: '1944' });
  assert.equal(serialDifference.outcome, 'ALREADY_RECORDED');
  assert.ok(serialDifference.flags.some(flag => flag.code === 'recorded_invoice_serial_discrepancy'));
  assert.notEqual(penguinEvaluation(penguinTx, { linkedDnNos: 'POPL/OTHER/26-27' }).outcome, 'ALREADY_RECORDED');
  assert.equal(evaluateDispatchRules({ source: penguinSource, orders: [penguinOrder], jobEntries: [penguinEntry],
    transactions: [penguinTx, { ...penguinTx, id: 3076 }] }).outcome, 'REVIEW_REQUIRED');
});

test('invoice 1853 reports its verified existing line and actual identity differences rather than generic duplicate warnings', () => {
  const source = { voucherTypeName: 'GST SALE', voucherNumber: '1853/2026-27', voucherDate: '2026-09-17',
    jobReference: '800', serialReference: '1756', challanNo: '1036', quantity: 160, partyName: 'Iris Global Services Limited',
    itemName: 'PRINTED CARD SET', description: 'HINDI VARNMALA CARDS\nGRADE (1-2)\n1CRTNX160 S.No 1756, JOB:- 800' };
  const entry = { jobNo: 800, serialNumber: 1756, jobCardId: 860, itemName: 'HINDI VARNMALA CARDS', partyName: 'VALEUR FABTEX PVT LTD', qty: 4866 };
  const order = { id: 1751, jobCardNo: 800, jobCardId: 860, itemName: entry.itemName, partyName: entry.partyName, orderQty: 4866, pendingQty: 1616 };
  const transaction = { id: 3059, invoiceNo: source.voucherNumber, dnNo: 'POPL/1024/26-27', challanNo: '1853',
    dispatchQty: '160.0000', dispatchOrderId: 1751, jobCardNo: 800, jobCardId: 860, itemName: entry.itemName, partyName: entry.partyName };
  const result = evaluateDispatchRules({ source, orders: [order], jobEntries: [entry], transactions: [transaction], localConflicts: [{ kind: 'SNO_REUSE' }, { kind: 'MULTI_CHALLAN_PARTIAL' }] });
  assert.equal(result.outcome, 'REVIEW_REQUIRED');
  assert.equal(result.duplicate, false);
  assert.deepEqual(result.payloads, []);
  assert.deepEqual(result.flags.map(flag => flag.code), ['existing_invoice_identity_conflict']);
  assert.match(result.flags[0].reason, /transaction #3059 \/ DN POPL\/1024\/26-27/);
  assert.match(result.flags[0].reason, /Source challan 1036; ERP challan 1853/);
  assert.match(result.flags[0].reason, /Source buyer Iris Global Services Limited; ERP party VALEUR FABTEX PVT LTD/);
  assert.equal(result.erpTransactionId, undefined, 'A conflicting record must not be marked verified');
  for (const change of [{ dispatchQty: '161' }, { jobCardId: 999 }, { invoiceNo: '1853/2025-26' }, { itemName: 'DIFFERENT CARDS' }, { dispatchOrderId: 999 }])
    assert.equal(existingInvoiceIdentityConflict(source, [order], [entry], [{ ...transaction, ...change }]), null);
  assert.equal(existingInvoiceIdentityConflict(source, [order], [entry], [transaction, { ...transaction, id: 3060 }]), null);
});

test('a wrong-party existing invoice is held without creating a duplicate, even when document and quantity match', () => {
  const result = evaluateDispatchRules({ source, transactions: [transaction] });
  assert.equal(result.outcome, 'REVIEW_REQUIRED');
  assert.equal(result.existingTransaction.id, 44);
  assert.ok(result.flags.some(flag => flag.code === 'party_name_mismatch' && flag.severity === 'block'));
  assert.equal(result.payloads.length, 0);
  assert.ok(result.flags.some(flag => flag.code === 'chalan_date_mismatch' && flag.severity === 'visibility'));
  assert.equal(needsDispatchReview({ processingState: result.outcome, flags: result.flags }), true);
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
  assert.equal(result.processingState, 'REVIEW_REQUIRED');
  assert.equal(result.erpTransactionId, 44);
  assert.equal(current.processingState, 'REVIEW_REQUIRED');
  assert.equal(lookups, 0); assert.equal(fmsReads, 0); assert.equal(writes, 0);
});

test('fresh FMS and invoice verification moves an already-saved entry out of review without any ERP write', async () => {
  const db = reset(); Object.assign(current, penguinSource);
  const { evaluateDispatchLine } = await applicationModule('src/lib/dispatch-processing.js', { ...services,
    listDispatchTransactions: async () => [penguinTx],
    lookupCandidatesForLine: async () => ({ orders: [penguinOrder], jobCards: [], jobEntries: [penguinEntry] }),
  }, overrides);
  const result = await evaluateDispatchLine(db, current._id, { autoPost: true });
  assert.equal(result.processingState, 'ALREADY_RECORDED');
  assert.equal(result.erpTransactionId, 3075);
  assert.equal(needsDispatchReview(result), false);
  assert.equal(current.challanNo, '1149');
  assert.equal(current.existingDispatch.challanNo, '2');
  assert.equal(writes, 0);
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
  assert.equal(result.processingState, 'REVIEW_REQUIRED');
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
