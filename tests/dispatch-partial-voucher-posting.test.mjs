import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { transactionMatchesPayload } from '../src/lib/dispatch-rules.mjs';

function setup() {
  const common = { companyKey: 'paras', voucherGuid: 'dn353', voucherNumber: 'POPL/353/26-27',
    voucherTypeName: 'Delivery Challan', voucherDate: '2026-05-29', challanNo: '11676',
    partyName: 'INNOVATIVE PRE-PRESS & PRINT PVT. LTD.', itemName: 'PRINTED SHEETS',
    sourcePresent: true, sourceAlterId: 1, version: 1, reportOnly: true, syncMode: 'RECONCILIATION', processingState: 'REVIEW_REQUIRED' };
  const rows = [
    { ...common, _id: new ObjectId(), sourceLineIndex: 0, description: 'GREEN LAM MINI SHADE CARD\n2 FRAME X 3000', quantity: 6000 },
    { ...common, _id: new ObjectId(), sourceLineIndex: 1, description: 'MIKASA SHADE CARD\n3 FRAME X 7500', quantity: 7500 },
  ];
  return memorySaveDb({ dispatch_lines: rows,
    dispatch_documents: [{ companyKey: 'paras', voucherGuid: 'dn353', documentState: 'RECEIVED', alterId: 1 }],
    dispatch_settings: [{ _id: 'received-automation', companyKey: 'paras', enabled: true, generation: 'g1', enabledBy: 'admin' }],
  });
}
const order = { id: 1666, jobCardNo: 1068, itemName: 'GREEN LAM MINI SHADE CARD',
  partyName: 'INNOVATIVE PRE-PRESS & PRINT PVT. LTD.', pendingQty: '6600', orderQty: '42500' };
const existing = { id: 1241, challanNo: '11676', dnNo: 'POPL/353/26-27', invoiceNo: '', dispatchDate: '2026-05-29',
  jobCardNo: 112, dispatchOrderId: 235, itemName: 'MIKASA 1MM SHADE CARD', dispatchQty: '7500', partyName: order.partyName };

test('the real evaluator and writer post only the clean delivery item while keeping an unmatched sibling held', async t => {
  const before = process.env.TALLY_COMPANY_NAME;
  process.env.TALLY_COMPANY_NAME = 'PARAS';
  t.after(() => { if (before === undefined) delete process.env.TALLY_COMPANY_NAME; else process.env.TALLY_COMPANY_NAME = before; });
  const db = setup(), transactions = [], sent = [];
  const services = {
    dispatchWritesEnabled: () => true, dispatchWriteMode: () => 'legacy-batch', listDispatchOrders: async () => [order], appendDispatchAudit: async () => {},
    listDispatchTransactions: async () => transactions, getDispatchTransaction: async () => null,
    lookupCandidatesForLine: async source => ({ orders: source.quantity === 6000 ? [order] : [], jobCards: [], jobEntries: [] }),
    findFmsEntries: async () => [], checkDispatchDuplicate: async () => null,
    verifyDispatchPayloads: async (payloads, options) => {
      const verified = payloads.flatMap(payload => transactions.filter(tx => transactionMatchesPayload(tx, payload, options)));
      return { complete: verified.length === payloads.length, verified, missing: payloads.filter(payload => !transactions.some(tx => transactionMatchesPayload(tx, payload, options))) };
    },
    recordDispatchPayloads: async payloads => { sent.push(...payloads); transactions.push(...payloads.map(payload => ({ ...payload, id: 999 }))); return { status: 200 }; },
  };
  const worker = await applicationModule('src/lib/dispatch-received-push.js', services, new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));
  const run = await worker.startReceivedPush(db, { type: 'automatic-received', userId: 'admin', companyKey: 'paras', generation: 'g1' }, { scope: { companyKey: 'paras' }, automatic: true });
  const result = await worker.stepReceivedPush(db, run.runId);
  assert.equal(result.totals.posted, 1, result.lastResult.message);
  assert.equal(result.totals.held, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].dispatchQty, '6000');
  assert.equal(db.state.dispatch_lines[0].processingState, 'POSTED');
  assert.equal(db.state.dispatch_lines[1].processingState, 'REVIEW_REQUIRED');
});

test('authorized automatic queue adds the missing line of a partly recorded voucher and never resends its verified sibling', async t => {
  const before = process.env.TALLY_COMPANY_NAME;
  process.env.TALLY_COMPANY_NAME = 'PARAS';
  t.after(() => { if (before === undefined) delete process.env.TALLY_COMPANY_NAME; else process.env.TALLY_COMPANY_NAME = before; });
  const db = setup(), transactions = [{ ...existing }], sent = [];
  const services = {
    dispatchWritesEnabled: () => true, dispatchWriteMode: () => 'legacy-batch', listDispatchOrders: async () => [order], appendDispatchAudit: async () => {},
    listDispatchTransactions: async () => transactions, getDispatchTransaction: async () => null,
    findFmsEntries: async () => [], lookupCandidatesForLine: async () => ({ orders: [order], jobCards: [], jobEntries: [] }),
    checkDispatchDuplicate: async () => ({ challanExists: true, dnExists: true }),
    verifyDispatchPayloads: async (payloads, options) => {
      const verified = payloads.map(payload => transactions.find(tx => transactionMatchesPayload(tx, payload, options))).filter(Boolean);
      return { complete: verified.length === payloads.length, verified, missing: payloads.filter(payload => !transactions.some(tx => transactionMatchesPayload(tx, payload, options))) };
    },
    recordDispatchPayloads: async payloads => {
      sent.push(...payloads);
      assert.equal(payloads.length, 1);
      assert.equal(payloads[0].dispatchOrderId, 1666);
      assert.equal(payloads[0].dispatchQty, '6000');
      transactions.push({ ...payloads[0], id: 3316 });
      return { status: 200 };
    },
  };
  const worker = await applicationModule('src/lib/dispatch-received-push.js', services,
    new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));
  const actor = { type: 'automatic-received', userId: 'admin', companyKey: 'paras', generation: 'g1' };
  const run = await worker.startReceivedPush(db, actor, { scope: { companyKey: 'paras' }, automatic: true });
  const result = await worker.stepReceivedPush(db, run.runId);
  assert.equal(result.totals.posted, 1, result.lastResult.message);
  assert.equal(result.totals.alreadyRecorded, 1);
  assert.equal(result.totals.held, 0);
  assert.equal(db.state.dispatch_lines[0].erpTransactionId, 3316);
  assert.equal(db.state.dispatch_lines[1].erpTransactionId, 1241);
  assert.equal(transactions.length, 2);
  const next = await worker.startReceivedPush(db, actor, { scope: { companyKey: 'paras' }, automatic: true });
  assert.equal(next.status, 'COMPLETED');
  assert.equal(sent.length, 1, 'Later ticks must not resend either physical entry');
});

test('a concurrent sibling reconciliation retries only a temporary shared-challan dependency', async () => {
  const db = setup();
  let missingChecks = 0, posts = 0;
  const worker = await applicationModule('src/lib/dispatch-received-push.js', {
    dispatchWritesEnabled: () => true, appendDispatchAudit: async () => {},
    evaluateDispatchLine: async (_db, id) => {
      const row = db.state.dispatch_lines.find(row => String(row._id) === String(id));
      if (row.quantity === 7500) { row.processingState = 'ALREADY_RECORDED'; row.flags = []; }
      else {
        row.processingState = ++missingChecks === 1 ? 'REVIEW_REQUIRED' : 'READY_TO_POST';
        row.flags = missingChecks === 1 ? [{ code: 'multi_chalan_dedup_gap', severity: 'block' }] : [];
      }
      return { ...row };
    },
    postDispatchVoucher: async () => { posts++; return [{ processingState: 'POSTED' }]; },
  }, new Set(['src/lib/dispatch-processing.js', 'src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));
  const run = await worker.startReceivedPush(db, { type: 'user', userId: 'admin' });
  const result = await worker.stepReceivedPush(db, run.runId);
  assert.equal(missingChecks, 2);
  assert.equal(posts, 1);
  assert.equal(result.totals.posted, 1);
});

test('an approved standalone invoice item posts while its unapproved source sibling stays held', async () => {
  const db = setup(), transactions = [], sent = [];
  for (const row of db.state.dispatch_lines) {
    row.voucherTypeName = 'GST SALE'; row.voucherNumber = 'INV/1';
    row.jobReference = '1068'; row.linkedDnNos = '';
  }
  db.state.dispatch_lines[1].tallyJsonEvidence = { references: { allocationRequired: true } };
  db.state.dispatch_lines[1].reviewHold = { importId: 'source-review', reason: 'Component allocation missing' };
  const worker = await applicationModule('src/lib/dispatch-received-push.js', {
    dispatchWritesEnabled: () => true, dispatchWriteMode: () => 'legacy-batch', listDispatchOrders: async () => [order], appendDispatchAudit: async () => {},
    listDispatchTransactions: async () => transactions, getDispatchTransaction: async () => null,
    lookupCandidatesForLine: async () => ({ orders: [order], jobCards: [], jobEntries: [] }),
    checkDispatchDuplicate: async () => null,
    verifyDispatchPayloads: async (payloads, options) => {
      const verified = payloads.flatMap(payload => transactions.filter(tx => transactionMatchesPayload(tx, payload, options)));
      return { complete: verified.length === payloads.length, verified, missing: [] };
    },
    recordDispatchPayloads: async payloads => {
      sent.push(...payloads); transactions.push(...payloads.map(payload => ({ ...payload, id: 999 })));
      return { status: 200 };
    },
  }, new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));
  const run = await worker.startReceivedPush(db, { type: 'user', userId: 'admin' });
  const result = await worker.stepReceivedPush(db, run.runId);
  assert.equal(result.totals.posted, 1, result.lastResult.message);
  assert.equal(result.totals.held, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].invoiceNo, 'INV/1');
  assert.equal(sent[0].dispatchType, 'Invoice');
  assert.equal(sent[0].dispatchQty, '6000');
  assert.equal(db.state.dispatch_lines[1].reviewHold.importId, 'source-review');
  assert.equal(db.state.dispatch_lines[1].processingState, 'REVIEW_REQUIRED');
});
