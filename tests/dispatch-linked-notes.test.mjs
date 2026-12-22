import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { evaluateDispatchRules, transactionMatchesPayload, recordedDispatchForSource } from '../src/lib/dispatch-rules.mjs';

const title = 'LIL LEGENDS: MY FIRST BOOK OF FLAGS';
const party = 'OSWAAL BOOKS AND LEARNING PRIVATE LIMITED';
const source = { companyKey: 'paras', voucherTypeName: 'GST SALE', voucherNumber: '812/2026-27', voucherDate: '2026-06-27',
  challanNo: '11668 , 11785', linkedDnNos: 'POPL/345/26-27, POPL/395/26-27', itemName: 'PRINTING CHARGES FOR :- JOB WORK', description: title,
  jobReference: '29', quantity: 1019, unit: 'Nos', partyName: party, rate: '167.15/Nos', invoiceBilling: { jobValue: '174728.85' } };
const order = { id: 645, jobCardNo: 29, itemName: title, partyName: party, orderQty: '1000', pendingQty: '0' };
const transactions = () => [
  { id: 1094, challanNo: '11667,11668', dnNo: 'POPL/345/26-27', dispatchDate: '2026-05-27', dispatchQty: '4', effectiveQty: '4' },
  { id: 1334, challanNo: '11785', dnNo: 'POPL/395/26-27', dispatchDate: '2026-06-09', dispatchQty: '1015', effectiveQty: '1015' },
].map(tx => ({ ...tx, dispatchType: 'Delivery Note', jobCardNo: 29, itemName: title, partyName: party, invoiceNo: source.voucherNumber, jobValue: '0' }));
let ledger = transactions();
const { verifyLinkedNotes } = await applicationModule('src/lib/dispatch-linked-notes.js', { listDispatchTransactions: async () => ledger }, new Set(['src/lib/dispatch-erp-client.js']));
function setup() {
  ledger = transactions();
  const documents = ledger.map((tx, i) => ({ companyKey: 'paras', voucherGuid: `dn-${i}`, voucherNumber: tx.dnNo, voucherTypeName: 'Delivery Challan', voucherDate: tx.dispatchDate, documentState: 'RECEIVED' }));
  const rows = documents.map(d => ({ companyKey: 'paras', voucherGuid: d.voucherGuid, sourcePresent: true, processingState: 'REVIEW_REQUIRED' }));
  const db = memorySaveDb({ dispatch_documents: documents, dispatch_lines: rows });
  const line = { ...source, proposedPayloads: evaluateDispatchRules({ source, orders: [order] }).payloads };
  return { db, line };
}
test('a recorded multi-product DN allocates only the current invoice products, preserving another invoice ownership', async () => {
  const { db, line } = setup();
  const unrelated = { ...ledger[0], id: 9999, itemName: 'Another product', invoiceNo: 'OTHER/26-27' };
  ledger.push(unrelated);
  for (const [index, row] of db.state.dispatch_lines.entries()) {
    row.processingState = 'POSTED';
    row.proposedPayloads = [ledger[index], ...(index === 0 ? [unrelated] : [])];
  }
  line.proposedPayloads = evaluateDispatchRules({ source, orders: [order], linkedDnQuantityVerified: true }).payloads;
  const verified = await verifyLinkedNotes(db, [line], { attachTransactionIds: true });
  assert.equal(verified.length, 3, 'retain fresh sibling evidence for shared-challan duplicate checks');
  assert.deepEqual(line.proposedPayloads[0].linkedDnIds, [1094, 1334]);
  assert.equal(unrelated.invoiceNo, 'OTHER/26-27');
});
test('bill 812 verifies 4 + 1015 ERP deliveries despite unresolved local DN rows, then bills with zero physical quantity', async () => {
  const { db, line } = setup();
  const verified = await verifyLinkedNotes(db, [line]);
  assert.equal(verified.length, 2);
  assert.equal(verified.reduce((n, p) => n + Number(p.dispatchQty), 0), 1019);
  const result = evaluateDispatchRules({ source, orders: [order], linkedDnQuantityVerified: true });
  assert.equal(result.outcome, 'READY_TO_POST');
  assert.equal(result.payloads[0].effectiveQty, '0');
  assert.equal(result.payloads[0].dispatchType, 'Only for Invoice');
  assert.equal(result.payloads[0].jobValue, '174728.85');
  assert.equal(result.payloads[0].rate, '167.15');
  assert.ok(evaluateDispatchRules({ source, orders: [order] }).flags.some(f => f.code === 'qty_exceeds_order'));
});

test('a bulk audit can verify against one transaction snapshot without falling back to another ledger', async () => {
  const { db, line } = setup();
  const snapshot = transactions();
  ledger = [];
  const filters = [];
  const verified = await verifyLinkedNotes(db, [line], { readTransactions: async filter => {
    filters.push(filter);
    return snapshot.filter(tx => Object.entries(filter).every(([key, value]) => String(tx[key]) === String(value)));
  } });
  assert.equal(verified.length, 2);
  assert.ok(filters.some(filter => filter.jobCardNo));
  assert.ok(filters.some(filter => filter.challanNo));
  await assert.rejects(verifyLinkedNotes(db, [line], { readTransactions: async () => [] }), /verification/);
});
test('ERP fallback retains exact party, product, dates, counted quantity and invoice ownership checks', async () => {
  for (const change of [{ partyName: 'OTHER BUYER' }, { itemName: 'OTHER BOOK' }, { dispatchDate: '2026-06-28' }, { effectiveQty: '0' }, { invoiceNo: 'OTHER/26-27' }, { dispatchQty: '3', effectiveQty: '3' }]) {
    const { db, line } = setup(); ledger[0] = { ...ledger[0], ...change };
    await assert.rejects(verifyLinkedNotes(db, [line]), /verification|allocation/);
  }
});
test('invoice value is never considered recorded just because a linked delivery carries the invoice number', () => {
  const payload = evaluateDispatchRules({ source, orders: [order], linkedDnQuantityVerified: true }).payloads[0];
  assert.equal(recordedDispatchForSource({ ...source, quantity: 1015, challanNo: '11785' }, transactions()), null);
  assert.equal(transactionMatchesPayload({ ...payload, dispatchType: 'Delivery Note', jobValue: '0' }, payload, { strictDocument: true }), false);
  assert.equal(transactionMatchesPayload({ ...payload, jobValue: '170325.85' }, payload, { strictDocument: true }), false);
  assert.equal(transactionMatchesPayload({ ...payload }, payload, { strictDocument: true }), true);
});

test('invoice posting attaches database DN IDs, preserving document references and zero effective quantity', async () => {
  const { db, line } = setup();
  await verifyLinkedNotes(db, [line], { attachTransactionIds: true });
  const payload = line.proposedPayloads[0];
  assert.deepEqual(payload.linkedDnIds, [1094, 1334]);
  assert.equal(payload.linkedDnNos, source.linkedDnNos);
  assert.equal(payload.effectiveQty, '0');
  assert.equal(payload.challanStatus, undefined);
});

test('read-only verification does not attach IDs, and invalid/foreign or reused DN identities cannot be attached', async () => {
  const { db, line } = setup();
  await verifyLinkedNotes(db, [line]);
  assert.equal(line.proposedPayloads[0].linkedDnIds, undefined);
  for (const id of ['DN-123', 0, -1, 1.5]) {
    const { db, line } = setup(); ledger[0].id = id;
    await assert.rejects(verifyLinkedNotes(db, [line], { attachTransactionIds: true }));
    assert.equal(line.proposedPayloads[0].linkedDnIds, undefined);
  }
  const repeated = setup();
  const payload = repeated.line.proposedPayloads[0];
  repeated.line.proposedPayloads = [{ ...payload, dispatchQty: '4' }, { ...payload, dispatchQty: '1015' }];
  await assert.rejects(verifyLinkedNotes(repeated.db, [repeated.line], { attachTransactionIds: true }), /uniquely allocated/);
  assert.ok(repeated.line.proposedPayloads.every(p => p.linkedDnIds === undefined));
});

test('DN IDs are scoped to the invoice product, excluding other products on the same delivery', async () => {
  const { db, line } = setup();
  ledger.push({ ...ledger[0], id: 9000, itemName: 'ANOTHER PRODUCT', dispatchQty: '55', effectiveQty: '55' });
  await verifyLinkedNotes(db, [line], { attachTransactionIds: true });
  assert.deepEqual(line.proposedPayloads[0].linkedDnIds, [1094, 1334]);
});
