import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { transactionMatchesPayload, evaluateDispatchRules } from '../src/lib/dispatch-rules.mjs';

let enabled = true, writes = [], evaluations = [], hold = false, pauseEvaluation, wrongDn = false;
const services = {
  appendDispatchAudit: async () => {},
  dispatchWritesEnabled: () => enabled,
  evaluateDispatchLine: async (db, id, options) => {
    evaluations.push({ id: String(id), ...options });
    if (pauseEvaluation) await pauseEvaluation();
    const row = db.state.dispatch_lines.find(row => String(row._id) === String(id));
    row.processingState = hold ? 'REVIEW_REQUIRED' : 'READY_TO_POST';
    row.flags = hold ? [{ code: 'missing_dispatch_order', severity: 'block' }] : [];
    return { ...row };
  },
  postDispatchVoucher: async (db, company, guid, options) => {
    assert.equal(db.state.dispatch_push_runs[0].status, 'BUSY');
    assert.equal(db.state.dispatch_push_runs[0].runId, options.receivedPushRunId);
    writes.push(guid);
    const rows = db.state.dispatch_lines.filter(row => row.companyKey === company && row.voucherGuid === guid && row.processingState === 'READY_TO_POST');
    for (const row of rows) row.processingState = 'POSTED';
    return rows;
  },
  listDispatchTransactions: async () => [{ ...dnPayload(), id: 101, ...(wrongDn ? { dnNo: 'OTHER-DN' } : {}) }],
};
const { receivedPushPreview, startReceivedPush, stepReceivedPush, endReceivedPush } = await applicationModule('src/lib/dispatch-received-push.js', services,
  new Set(['src/lib/dispatch-processing.js', 'src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));

const dnPayload = () => ({ dnNo: 'POPL/2/26-27', invoiceNo: '', dispatchType: 'Delivery Note', challanNo: '200', itemName: 'Science 8', jobCardNo: 100, dispatchQty: '100', dispatchDate: '2026-04-01', partyName: 'School' });
function line(guid, extra = {}) {
  return { _id: new ObjectId(), companyKey: 'paras', voucherGuid: guid, voucherNumber: guid,
    voucherDate: '2026-04-01', voucherTypeName: 'Delivery Challan', sourcePresent: true, sourceAlterId: 1,
    processingState: 'UNPROCESSED', version: 1, reportOnly: true, syncMode: 'RECONCILIATION', sourceLineIndex: 0,
    quantity: 100, itemName: 'Science 8', partyName: 'School', challanNo: '200', proposedPayloads: [dnPayload()], ...extra };
}
function setup(rows) {
  enabled = true; writes = []; evaluations = []; hold = false; pauseEvaluation = null; wrongDn = false;
  return memorySaveDb({ dispatch_lines: rows, dispatch_documents: rows.map(row => ({ companyKey: row.companyKey, voucherGuid: row.voucherGuid, voucherNumber: row.voucherNumber, voucherTypeName: row.voucherTypeName, documentState: 'RECEIVED' })) });
}

test('preview uses received open lines from February, excludes attempted/changed/completed rows, and orders DNs before invoices', async () => {
  const db = setup([
    line('INV/1', { voucherTypeName: 'GST SALE', voucherDate: '2026-02-01' }), line('DN/10'), line('DN/2'),
    line('jan', { voucherDate: '2026-01-31' }), line('old-posted', { processingState: 'POSTED' }),
    line('changed', { processingState: 'SOURCE_CHANGED_AFTER_POST' }), line('attempted', { attemptId: 'old' }),
  ]);
  const preview = await receivedPushPreview(db);
  assert.deepEqual(preview.queue.map(row => row.voucherGuid), ['DN/2', 'DN/10', 'INV/1']);
  assert.equal(preview.candidates, 3);
  assert.equal(preview.deliveryNotes, 2);
  assert.equal(writes.length, 0);
  assert.equal(evaluations.length, 0);
});

test('server write switch remains required; starting a run does not write and explicit steps keep import modes intact', async () => {
  const db = setup([line('DN/2')]);
  enabled = false;
  await assert.rejects(startReceivedPush(db, { userId: 'admin' }), /posting is disabled/);
  assert.equal(db.state.dispatch_push_runs?.length || 0, 0);
  enabled = true;
  const run = await startReceivedPush(db, { userId: 'admin' });
  assert.equal(writes.length, 0);
  const next = await stepReceivedPush(db, run.runId);
  assert.equal(next.status, 'COMPLETED');
  assert.equal(next.totals.posted, 1);
  assert.equal(db.state.dispatch_lines[0].reportOnly, true);
  assert.equal(db.state.dispatch_lines[0].syncMode, 'RECONCILIATION');
  await assert.rejects(stepReceivedPush(db, run.runId), /processing, stopped or completed/);
  assert.equal(writes.length, 1);
  const empty = await startReceivedPush(db, { userId: 'admin' });
  assert.equal(empty.status, 'COMPLETED');
  assert.equal(empty.totalVouchers, 0);
});

test('run processes all snapshot delivery notes before invoices and resumes the existing run', async () => {
  const db = setup([line('invoice', { voucherTypeName: 'Sales' }), line('dn')]);
  const run = await startReceivedPush(db, { userId: 'admin' });
  assert.equal((await startReceivedPush(db, { userId: 'admin' })).runId, run.runId);
  const first = await stepReceivedPush(db, run.runId);
  assert.equal(first.processedVouchers, 1);
  assert.deepEqual(writes, ['dn']);
  assert.equal(first.nextType, 'Sales');
  await stepReceivedPush(db, run.runId);
  assert.deepEqual(writes, ['dn', 'invoice']);
});

test('two callers cannot run the same step concurrently', async () => {
  const db = setup([line('dn')]);
  const run = await startReceivedPush(db, { userId: 'admin' });
  let entered, release;
  const waiting = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  pauseEvaluation = async () => { entered(); await gate; };
  const first = stepReceivedPush(db, run.runId);
  await waiting;
  await assert.rejects(stepReceivedPush(db, run.runId), /processing, stopped or completed/);
  release(); await first;
  assert.equal(writes.length, 1);
});

test('review flags hold the voucher without an ERP write', async () => {
  const db = setup([line('dn')]); hold = true;
  const run = await startReceivedPush(db, { userId: 'admin' });
  const next = await stepReceivedPush(db, run.runId);
  assert.equal(writes.length, 0);
  assert.equal(next.totals.held, 1);
});

test('ending a paused run prevents later steps; an active request cannot be ended prematurely', async () => {
  const db = setup([line('dn')]);
  const run = await startReceivedPush(db, { userId: 'admin' });
  db.state.dispatch_push_runs[0].status = 'BUSY';
  await assert.rejects(endReceivedPush(db, run.runId, { userId: 'admin' }), /still be processing/);
  db.state.dispatch_push_runs[0].updatedAt = new Date(Date.now() - 11 * 60_000);
  assert.equal((await endReceivedPush(db, run.runId, { userId: 'admin' })).status, 'STOPPED');
  await assert.rejects(stepReceivedPush(db, run.runId), /processing, stopped or completed/);
  assert.equal(writes.length, 0);
});

test('a source version change or previous write attempt after preview prevents processing', async () => {
  for (const change of [{ sourceAlterId: 2 }, { sourceFingerprint: 'changed-parser' }, { attemptId: 'other-attempt' }]) {
    const db = setup([line('dn')]);
    const run = await startReceivedPush(db, { userId: 'admin' });
    Object.assign(db.state.dispatch_lines[0], change);
    const result = await stepReceivedPush(db, run.runId);
    assert.equal(result.totals.held, 1);
    assert.equal(evaluations.length, 0);
    assert.equal(writes.length, 0);
  }
});

function invoiceSetup(quantities = [100]) {
  const dn = line('POPL/2/26-27', { processingState: 'ALREADY_RECORDED' });
  const invoices = quantities.map(quantity => line('INV/7', { voucherTypeName: 'GST SALE', voucherDate: '2026-04-10', linkedDnNos: 'POPL/2/26-27', quantity,
    proposedPayloads: [{ ...dnPayload(), dnNo: '', invoiceNo: 'INV/7', linkedDnNos: 'POPL/2/26-27', dispatchType: 'Only for Invoice', dispatchQty: String(quantity), dispatchDate: '2026-04-10' }] }));
  return setup([dn, ...invoices]);
}

test('a later invoice can use an exactly verified earlier DN without changing either date', async () => {
  const db = invoiceSetup();
  const run = await startReceivedPush(db, { userId: 'admin' });
  const next = await stepReceivedPush(db, run.runId);
  assert.equal(next.totals.posted, 1);
  assert.deepEqual(writes, ['INV/7']);
  assert.ok(evaluations.some(options => options.linkedDnQuantityVerified === true));
  assert.equal(db.state.dispatch_lines[0].voucherDate, '2026-04-01');
  assert.equal(db.state.dispatch_lines[1].voucherDate, '2026-04-10');
});

test('wrong DN identity and double allocated invoice quantities cannot post', async () => {
  for (const quantities of [[100], [60, 60]]) {
    const db = invoiceSetup(quantities); wrongDn = quantities.length === 1;
    const run = await startReceivedPush(db, { userId: 'admin' });
    const next = await stepReceivedPush(db, run.runId);
    assert.equal(writes.length, 0);
    assert.ok(next.totals.held > 0);
    assert.match(next.lastResult.message, /identity|quantity/);
    assert.ok(db.state.dispatch_lines.filter(row => row.voucherGuid === 'INV/7').every(row => row.processingState === 'REVIEW_REQUIRED' && row.flags.some(flag => flag.code === 'received_push_review')));
  }
});

test('strict received-data verification requires exact document identity, party and date', () => {
  const payload = dnPayload();
  assert.equal(transactionMatchesPayload({ ...payload }, payload, { strictDocument: true }), true);
  for (const changes of [{ dnNo: 'wrong' }, { dnNo: '' }, { dispatchDate: '2026-04-02' }, { partyName: '' }]) {
    assert.equal(transactionMatchesPayload({ ...payload, ...changes }, payload, { strictDocument: true }), false);
  }
});

test('pending physical quantity is waived for invoice-only records only after linked-DN verification', () => {
  const source = { voucherTypeName: 'GST SALE', voucherNumber: 'INV/7', voucherDate: '2026-04-10', linkedDnNos: 'POPL/2/26-27', challanNo: '200', itemName: 'Science 8', partyName: 'School', quantity: 100, jobReference: '100' };
  const orders = [{ id: 1, jobCardNo: 100, itemName: 'Science 8', partyName: 'School', orderQty: 100, pendingQty: 0 }];
  assert.ok(evaluateDispatchRules({ source, orders }).flags.some(flag => flag.code === 'qty_exceeds_pending'));
  assert.ok(!evaluateDispatchRules({ source, orders, linkedDnQuantityVerified: true }).flags.some(flag => flag.code === 'qty_exceeds_pending'));
  assert.ok(evaluateDispatchRules({ source: { ...source, linkedDnNos: '' }, orders, linkedDnQuantityVerified: true }).flags.some(flag => flag.code === 'qty_exceeds_pending'));
});

test('the real evaluator and writer attach a later invoice to a verified DN rather than treating the DN as an existing invoice', async () => {
  const db = invoiceSetup();
  db.state.dispatch_documents[0].challanNo = '200';
  let sent = 0;
  const transactions = [{ ...dnPayload(), id: 101 }];
  const realServices = {
    dispatchWritesEnabled: () => true,
    dispatchWriteMode: () => 'legacy-batch',
    appendDispatchAudit: async () => {},
    listDispatchTransactions: async () => transactions,
    getDispatchTransaction: async () => null,
    lookupCandidatesForLine: async () => ({ orders: [{ id: 1, jobCardNo: 100, itemName: 'Science 8', partyName: 'School', pendingQty: 0, orderQty: 100 }], jobCards: [], jobEntries: [] }),
    checkDispatchDuplicate: async () => ({ challanExists: true, invoiceExists: false }),
    verifyDispatchPayloads: async (payloads, options) => {
      const verified = payloads.map(payload => transactions.find(tx => transactionMatchesPayload(tx, payload, options))).filter(Boolean);
      return { complete: verified.length === payloads.length, verified, missing: payloads.filter(payload => !transactions.some(tx => transactionMatchesPayload(tx, payload, options))) };
    },
    recordDispatchPayloads: async payloads => { sent++; transactions.push(...payloads.map(payload => ({ ...payload, id: 102 }))); return { status: 200 }; },
  };
  db.state.dispatch_lines[1].jobReference = '100';
  const actual = await applicationModule('src/lib/dispatch-received-push.js', realServices, new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));
  const run = await actual.startReceivedPush(db, { userId: 'admin' });
  const result = await actual.stepReceivedPush(db, run.runId);
  assert.equal(result.totals.posted, 1, result.lastResult.message);
  assert.equal(sent, 1);
  assert.equal(transactions[0].dnNo, 'POPL/2/26-27');
  assert.equal(transactions[1].invoiceNo, 'INV/7');
  assert.equal(transactions[1].dispatchType, 'Only for Invoice');
  assert.equal(transactions[1].dispatchDate, '2026-04-10');
  assert.equal(db.state.dispatch_lines[1].reportOnly, true);
});
