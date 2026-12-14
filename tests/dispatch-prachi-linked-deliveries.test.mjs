import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { distinctDeliveryDocuments } from '../src/lib/dispatch-delivery-identity.mjs';
import { transactionMatchesPayload } from '../src/lib/dispatch-rules.mjs';
import { dispatchWirePayload } from '../src/lib/dispatch-payload-contract.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

const party = 'PRACHI (INDIA) PRIVATE LIMITED(DELHI)';
const title = 'UKG LITERACY SKILLS (MRP. 300)';
const common = { companyKey: 'paras', sourcePresent: true, sourceAlterId: 1, version: 1,
  voucherTypeName: 'Delivery Challan', voucherDate: '2026-12-09', partyName: party, quantity: 5200,
  jobReference: '1483', serialReference: '2845', quantityRole: 'physical_item', unit: 'Nos',
  itemName: 'PRINTED BOOKS', description: 'UKG LITERACY SKILLS\nISBN:- 9789366123912\nS.No 2845, JOB:- 1483',
  processingState: 'REVIEW_REQUIRED', reportOnly: true, syncMode: 'RECONCILIATION', attemptId: null, erpTransactionId: null };
const first = { ...common, voucherGuid: 'dn1534', voucherNumber: 'POPL/1534/26-27', challanNo: '2328' };
const second = { ...common, voucherGuid: 'dn1536', voucherNumber: 'POPL/1536/26-27', challanNo: '2329' };

test('equal-quantity DNs require separate business numbers and explicit challans in the same FY', () => {
  assert.equal(distinctDeliveryDocuments(first, second), true);
  for (const change of [{ voucherNumber: first.voucherNumber }, { challanNo: first.challanNo },
    { challanNo: '' }, { challanNo: '0' }, { voucherDate: '' }, { voucherDate: '2025-12-09' },
    { voucherTypeName: 'GST SALE' }]) assert.equal(distinctDeliveryDocuments(first, { ...second, ...change }), false);
  assert.equal(distinctDeliveryDocuments(first, { ...second, challanNo: '', invoiceContext: { dispatchDocumentNumber: '2329' } }), true);
});

async function fixture(t, { sameChallan = false, pendingQty = 5200 } = {}) {
  const oldCompany = process.env.TALLY_COMPANY_NAME;
  process.env.TALLY_COMPANY_NAME = 'paras';
  t.after(() => { if (oldCompany === undefined) delete process.env.TALLY_COMPANY_NAME; else process.env.TALLY_COMPANY_NAME = oldCompany; });
  const existing = { id: 4380, challanNo: '2328', dispatchDate: first.voucherDate, dispatchQty: '5200', effectiveQty: '5200',
    itemName: title, partyName: party, dispatchType: 'Delivery Note', jobCardNo: 1483, jobCardId: 1584,
    dispatchOrderId: 2178, dnNo: first.voucherNumber, invoiceNo: '', unit: 'Nos', isAdhoc: false, isBillable: false };
  const dn1 = { ...first, _id: new ObjectId(), processingState: 'POSTED', erpTransactionId: 4380,
    proposedPayloads: [{ ...existing }], writePayloads: [{ ...existing }] };
  const dn2 = { ...second, _id: new ObjectId(), ...(sameChallan ? { challanNo: '2328' } : {}) };
  const invoice = { ...common, _id: new ObjectId(), voucherGuid: 'bill2819', voucherNumber: '2819/2026-27',
    voucherTypeName: 'GST SALE', voucherDate: '2026-12-11', quantity: 10400, challanNo: '',
    itemName: 'PRINTING CHARGES FOR :- JOB WORK', rate: 17.09, amount: 177688,
    linkedDnNos: `${first.voucherNumber}, ${second.voucherNumber}` };
  const policy = { _id: 'received-automation', enabled: true, companyKey: 'paras', generation: 'test-generation', automaticInvoiceBilling: true };
  const db = memorySaveDb({ dispatch_lines: [dn1, dn2, invoice], dispatch_settings: [policy],
    dispatch_documents: [dn1, dn2, invoice].map(row => ({ companyKey: 'paras', voucherGuid: row.voucherGuid,
      voucherNumber: row.voucherNumber, voucherTypeName: row.voucherTypeName, voucherDate: row.voucherDate,
      challanNo: row.challanNo, documentState: 'RECEIVED', lines: [] })) });
  db.client = { startSession: () => ({ withTransaction: async work => work(), endSession: async () => {} }) };
  const ledger = [{ ...existing }], sent = [];
  const entry = { id: 17604, jobNo: 1483, serialNumber: 2845, jobCardId: 1584, date: '28/10/2026',
    partyName: 'PRACHI (INDIA) PRIVATE LIMITED', itemName: title, qty: 10400 };
  const orders = () => [{ id: 2178, jobCardNo: 1483, jobCardId: 1584, partyName: party, itemName: title,
    orderQty: 10400, pendingQty: pendingQty - ledger.filter(tx => tx.id !== 4380).reduce((sum, tx) => sum + Number(tx.effectiveQty), 0) }];
  const services = {
    getClientAliases: async () => ({ aliases: [party] }), appendDispatchAudit: async () => {},
    dispatchWritesEnabled: () => true, dispatchWriteMode: () => 'legacy-batch',
    findFmsEntries: async () => [entry], listDispatchOrders: async () => orders(),
    lookupCandidatesForLine: async () => ({ orders: orders(), jobEntries: [entry], jobCards: [] }),
    listDispatchTransactions: async (filters = {}) => ledger.filter(tx => Object.entries(filters).every(([key, value]) => String(tx[key]) === String(value))),
    getDispatchTransaction: async key => ledger.find(tx => tx.challanNo === key) || null,
    checkDispatchDuplicate: async ({ challanNo, dnNo, invoiceNo }) => ({
      challanExists: ledger.some(tx => tx.challanNo === challanNo),
      dnExists: Boolean(dnNo && ledger.some(tx => tx.dnNo === dnNo)),
      invoiceExists: Boolean(invoiceNo && ledger.some(tx => tx.invoiceNo === invoiceNo)),
    }),
    verifyDispatchPayloads: async (payloads, options) => {
      const verified = payloads.map(p => ledger.find(tx => transactionMatchesPayload(tx, p, options))).filter(Boolean);
      return { complete: verified.length === payloads.length, verified, missing: payloads.filter(p => !ledger.some(tx => transactionMatchesPayload(tx, p, options))) };
    },
    recordDispatchPayloads: async payloads => {
      for (const original of payloads) {
        const payload = dispatchWirePayload(original);
        if (payload.dispatchType === 'Only for Invoice') {
          assert.deepEqual(payload.linkedDnIds, [4380, 5000]);
          assert.equal(payload.effectiveQty, '0');
          assert.equal(payload.jobValue, '177688.00');
          payload.linkedDnIds.forEach(id => { ledger.find(tx => tx.id === id).invoiceNo = payload.invoiceNo; });
        }
        sent.push(payload); ledger.push({ ...payload, id: 5000 + sent.length - 1 });
      }
      return { ok: true };
    },
  };
  const api = await applicationModule('src/lib/dispatch-received-push.js', services,
    new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));
  const actor = { type: 'automatic-received', userId: 'authorized-test', companyKey: 'paras', generation: policy.generation };
  return { db, dn1, dn2, invoice, api, actor, ledger, sent };
}

test('automatic Prachi flow posts DN 1536 then bills 2819 against both deliveries without double counting', async t => {
  const f = await fixture(t);
  const run = await f.api.startReceivedPush(f.db, f.actor, { key: 'prachi-test', scope: { companyKey: 'paras' } });
  assert.equal(run.totalVouchers, 2);
  const delivery = await f.api.stepReceivedPush(f.db, run.runId, 'prachi-test');
  assert.equal(delivery.lastResult.voucherNumber, second.voucherNumber);
  assert.equal(delivery.totals.posted, 1, JSON.stringify(delivery.lastResult));
  assert.equal(f.ledger.reduce((sum, tx) => sum + Number(tx.effectiveQty), 0), 10400);
  const billed = await f.api.stepReceivedPush(f.db, run.runId, 'prachi-test');
  assert.equal(billed.status, 'COMPLETED');
  assert.equal(billed.totals.posted, 2, JSON.stringify(billed.lastResult));
  assert.equal(f.sent.length, 2);
  assert.equal(f.sent[0].dispatchType, 'Delivery Note');
  assert.equal(f.sent[1].dispatchType, 'Only for Invoice');
  assert.equal(f.ledger.reduce((sum, tx) => sum + Number(tx.effectiveQty), 0), 10400);
  assert.equal(f.ledger.filter(tx => tx.dispatchType === 'Delivery Note').length, 2);
  assert.ok(f.ledger.filter(tx => tx.dispatchType === 'Delivery Note').every(tx => tx.invoiceNo === f.invoice.voucherNumber));
  const retry = await f.api.startReceivedPush(f.db, f.actor, { key: 'prachi-retry', scope: { companyKey: 'paras' } });
  assert.equal(retry.totalVouchers, 0);
  assert.equal(f.sent.length, 2);
});

test('a shared challan still holds DN 1536 and prevents billing the unverified deliveries', async t => {
  const f = await fixture(t, { sameChallan: true });
  const run = await f.api.startReceivedPush(f.db, f.actor, { key: 'prachi-shared', scope: { companyKey: 'paras' } });
  const result = await f.api.stepReceivedPush(f.db, run.runId, 'prachi-shared');
  assert.equal(result.totals.posted, 0);
  assert.equal(f.sent.length, 0);
  const row = f.db.state.dispatch_lines.find(r => String(r._id) === String(f.dn2._id));
  assert.ok(row.flags.some(flag => flag.code === 'sno_reuse_different_dn'));
});

test('distinct DN numbers do not bypass a reduced pending quantity', async t => {
  const f = await fixture(t, { pendingQty: 5199 });
  const run = await f.api.startReceivedPush(f.db, f.actor, { key: 'prachi-capacity', scope: { companyKey: 'paras' } });
  const result = await f.api.stepReceivedPush(f.db, run.runId, 'prachi-capacity');
  assert.equal(result.totals.posted, 0);
  assert.equal(f.sent.length, 0);
  const row = f.db.state.dispatch_lines.find(r => String(r._id) === String(f.dn2._id));
  assert.ok(row.flags.some(flag => flag.code === 'qty_exceeds_pending'));
});
