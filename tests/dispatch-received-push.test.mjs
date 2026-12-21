import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { transactionMatchesPayload, evaluateDispatchRules } from '../src/lib/dispatch-rules.mjs';
import { setPostingRule } from '../src/lib/dispatch-posting-rules.mjs';

let enabled = true, writes = [], evaluations = [], hold = false, pauseEvaluation, wrongDn = false, maintenanceCalls = 0, evaluationError;
const services = {
  runDispatchMaintenance: async () => { maintenanceCalls++; return { verified: [] }; },
  appendDispatchAudit: async () => {},
  dispatchWritesEnabled: () => enabled,
  evaluateDispatchLine: async (db, id, options) => {
    if (evaluationError) throw evaluationError;
    evaluations.push({ id: String(id), ...options });
    if (pauseEvaluation) await pauseEvaluation(id);
    const row = db.state.dispatch_lines.find(row => String(row._id) === String(id));
    const held = typeof hold === 'function' ? hold(row) : hold;
    row.processingState = held ? 'REVIEW_REQUIRED' : 'READY_TO_POST';
    row.flags = held ? [{ code: 'missing_dispatch_order', severity: 'block' }] : [];
    return { ...row };
  },
  postDispatchVoucher: async (db, company, guid, options) => {
    const run = db.state.dispatch_push_runs.find(run => run._id === (options.receivedPushKey || 'received-push'));
    assert.equal(run.status, 'BUSY');
    assert.equal(run.runId, options.receivedPushRunId);
    writes.push(guid);
    const rows = db.state.dispatch_lines.filter(row => row.companyKey === company && row.voucherGuid === guid && row.processingState === 'READY_TO_POST');
    for (const row of rows) row.processingState = 'POSTED';
    return rows;
  },
  listDispatchTransactions: async () => [{ ...dnPayload(), id: 101, ...(wrongDn ? { dnNo: 'OTHER-DN' } : {}) }],
};
const { receivedPushSnapshot, receivedPushPreview, startReceivedPush, stepReceivedPush, endReceivedPush, runAutomaticReceivedPush, runHostedReceivedPush, runApprovedPeriodPush } = await applicationModule('src/lib/dispatch-received-push.js', services,
  new Set(['src/lib/dispatch-processing.js', 'src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));

const dnPayload = () => ({ dispatchOrderId: 1, effectiveQty: '100', dnNo: 'POPL/2/26-27', invoiceNo: '', dispatchType: 'Delivery Note', challanNo: '200', itemName: 'Science 8', jobCardNo: 100, dispatchQty: '100', dispatchDate: '2026-04-01', partyName: 'School' });
function line(guid, extra = {}) {
  return { _id: new ObjectId(), companyKey: 'paras', voucherGuid: guid, voucherNumber: guid,
    voucherDate: '2026-04-01', voucherTypeName: 'Delivery Challan', sourcePresent: true, sourceAlterId: 1,
    processingState: 'UNPROCESSED', version: 1, reportOnly: true, syncMode: 'RECONCILIATION', sourceLineIndex: 0,
    quantity: 100, itemName: 'Science 8', partyName: 'School', challanNo: '200', proposedPayloads: [dnPayload()], ...extra };
}
function setup(rows) {
  enabled = true; writes = []; evaluations = []; hold = false; pauseEvaluation = null; wrongDn = false; maintenanceCalls = 0; evaluationError = null;
  return memorySaveDb({ dispatch_lines: rows, dispatch_documents: rows.map(row => ({ companyKey: row.companyKey, voucherGuid: row.voucherGuid, voucherNumber: row.voucherNumber, voucherDate: row.voucherDate, voucherTypeName: row.voucherTypeName, documentState: 'RECEIVED' })) });
}
test('explicit OR scope is preserved alongside attempt guards in automatic and manual previews', async () => {
  const db = setup([line('selected'), line('other'), line('attempted', { attemptId: 'uncertain' })]);
  for (const automatic of [false, true]) {
    const result = await receivedPushPreview(db, { automatic, scope: { $or: [{ voucherNumber: 'selected' }, { voucherNumber: 'attempted' }] } });
    assert.deepEqual(result.queue.map(row => row.voucherNumber), ['selected']);
  }
});

test('a saved tolerance wakes a recently held voucher in the running automatic queue once', async () => {
  const held = line('held', { processingState: 'REVIEW_REQUIRED', evaluatedAt: new Date() });
  const pending = line('pending');
  const db = setup([held, pending]);
  const actor = { type: 'mcp', userId: 'owner' };
  // Start without a cooldown, then simulate the first voucher being held.
  delete held.evaluatedAt;
  await startReceivedPush(db, actor, { automatic: true });
  const run = db.state.dispatch_push_runs[0];
  run.cursor = 1;
  held.evaluatedAt = new Date();
  await setPostingRule(db, { companyKey: 'paras', partyName: 'School', tolerancePercent: 5,
    active: true, version: 0, note: 'Owner tolerance' }, actor);
  await startReceivedPush(db, actor, { automatic: true });
  assert.equal(run.queue.filter(item => item.voucherGuid === 'held').length, 2);
  assert.deepEqual(run.queue.findLast(item => item.voucherGuid === 'held').policyRecheckTokens, [held.policyRecheckToken]);
  await startReceivedPush(db, actor, { automatic: true });
  assert.equal(run.queue.filter(item => item.voucherGuid === 'held').length, 2);
  assert.equal(writes.length, 0);
});

function authorizeHosted(t, db) {
  const previous = process.env.TALLY_COMPANY_NAME;
  process.env.TALLY_COMPANY_NAME = 'PARAS';
  t.after(() => { if (previous === undefined) delete process.env.TALLY_COMPANY_NAME; else process.env.TALLY_COMPANY_NAME = previous; });
  db.state.dispatch_settings = [{ _id: 'received-automation', enabled: true, companyKey: 'paras', generation: 'g1', enabledBy: 'admin' }];
}

test('durable approved period posts in the application without admitting other months', async t => {
  const db = setup([line('OCT', { voucherDate: '2026-10-02' }), line('APRIL', { voucherDate: '2026-04-02' })]);
  authorizeHosted(t, db);
  db.state.dispatch_settings.push({ _id: 'approved-period-posting', enabled: true, companyKey: 'paras', from: '2026-10-01', to: '2026-11-18',
    queueKey: 'user-approved-test', actor: { type: 'user-request', authorization: 'User requested this period' } });
  const result = await runApprovedPeriodPush(db);
  assert.equal(result.run.status, 'COMPLETED');
  assert.deepEqual(writes, ['OCT']);
  assert.equal(db.state.dispatch_lines[1].processingState, 'UNPROCESSED');
});

test('automatic date cutoff excludes earlier vouchers while retaining their source records', async t => {
  const db = setup([line('JUNE', { voucherDate: '2026-06-27' }), line('AUGUST', { voucherDate: '2026-08-01' })]);
  authorizeHosted(t, db); db.state.dispatch_settings[0].automaticFrom = '2026-08-01';
  const result = await runHostedReceivedPush(db, { maxSteps: 5 });
  assert.equal(result.run.status, 'COMPLETED');
  assert.deepEqual(writes, ['AUGUST']);
  assert.equal(db.state.dispatch_lines[0].processingState, 'UNPROCESSED');
});

test('bridge and one-time Excel rows use the same automatic checks, posting and review states', async t => {
  const db = setup([
    line('BRIDGE-DN', { sourceKind: 'bridge', reportOnly: false, syncMode: 'LIVE' }),
    line('EXCEL-DN', { sourceKind: 'excel', excelImportId: 'excel:test', reportOnly: false, syncMode: 'BACKFILL' }),
    line('EXCEL-HELD', { sourceKind: 'excel', excelImportId: 'excel:test', reportOnly: false, syncMode: 'BACKFILL' }),
  ]);
  authorizeHosted(t, db);
  hold = row => row.voucherGuid === 'EXCEL-HELD';
  const result = await runHostedReceivedPush(db, { maxSteps: 10 });
  assert.equal(result.run.status, 'COMPLETED');
  assert.deepEqual(writes, ['BRIDGE-DN', 'EXCEL-DN']);
  assert.equal(db.state.dispatch_lines.find(row => row.voucherGuid === 'EXCEL-HELD').processingState, 'REVIEW_REQUIRED');
  assert.equal(db.state.dispatch_lines.find(row => row.voucherGuid === 'EXCEL-DN').processingState, 'POSTED');
  assert.equal(evaluations.length, 3);
  assert.ok(evaluations.every(options => options.strictDocument === true && options.autoPost === false));
});

test('compact polling status preserves progress and next type without transferring the queue', () => {
  const run = { runId: 'r1', status: 'RUNNING', cursor: 1, totals: { posted: 1 },
    updatedAt: new Date(), actor: { userId: 'admin' },
    queue: [{ voucherTypeName: 'Delivery Challan' }, { voucherTypeName: 'GST SALE' }] };
  const compact = { ...run, queue: undefined, queueLength: 2, nextType: 'GST SALE' };
  assert.deepEqual(receivedPushSnapshot(compact), receivedPushSnapshot(run));
  assert.equal(receivedPushSnapshot({ ...compact, cursor: 2, status: 'COMPLETED', nextType: undefined }).nextType, null);
  assert.equal(receivedPushSnapshot({ ...compact, queueLength: 0, cursor: 0, nextType: undefined }).totalVouchers, 0);
  assert.equal(receivedPushSnapshot(null), null);
});

test('hosted automation requires separate administrator authorization and the server write switch', async t => {
  const db = setup([line('DN/2')]);
  assert.deepEqual(await runHostedReceivedPush(db), { disabled: true });
  authorizeHosted(t, db);
  enabled = false;
  assert.deepEqual(await runHostedReceivedPush(db), { disabled: true });
  assert.equal(writes.length, 0);
});

test('hosted automation posts clean report-only imports without changing bridge settings or crossing company scope', async t => {
  const db = setup([line('DN/2'), line('OTHER', { companyKey: 'another' })]);
  authorizeHosted(t, db);
  const result = await runHostedReceivedPush(db);
  assert.equal(result.run.totals.posted, 1);
  assert.deepEqual(writes, ['DN/2']);
  assert.equal(db.state.dispatch_lines[0].reportOnly, true);
  assert.equal(db.state.dispatch_lines[0].syncMode, 'RECONCILIATION');
  assert.equal(db.state.dispatch_lines[1].processingState, 'UNPROCESSED');
});

test('stopping hosted automation fences a saved queue before its next voucher', async t => {
  const db = setup([line('DN/2'), line('DN/3')]);
  authorizeHosted(t, db);
  const first = await runHostedReceivedPush(db, { maxSteps: 1 });
  assert.equal(first.run.status, 'RUNNING');
  db.state.dispatch_settings[0].enabled = false;
  const stopped = await stepReceivedPush(db, first.run.runId, 'automatic-received:paras');
  assert.equal(stopped.status, 'STOPPED');
  assert.deepEqual(writes, ['DN/2']);
});

test('an active automatic queue admits newly received Excel/bridge vouchers before pending invoices without replaying completed work', async t => {
  const db = setup([line('DN/1'), line('INVOICE/9', { voucherTypeName: 'GST SALE', voucherDate: '2026-04-09' })]);
  authorizeHosted(t, db);
  const first = await runHostedReceivedPush(db, { maxSteps: 1 });
  assert.deepEqual(writes, ['DN/1']);
  const incoming = line('DN/2', { sourceKind: 'excel', excelImportId: 'excel:test', reportOnly: false, syncMode: 'BACKFILL', voucherDate: '2026-04-02' });
  db.state.dispatch_lines.push(incoming);
  db.state.dispatch_documents.push({ companyKey: 'paras', voucherGuid: incoming.voucherGuid, documentState: 'RECEIVED' });
  const completed = await runHostedReceivedPush(db, { maxSteps: 10 });
  assert.equal(completed.run.runId, first.run.runId);
  assert.equal(completed.run.status, 'COMPLETED');
  assert.equal(completed.run.totalVouchers, 3);
  assert.deepEqual(writes, ['DN/1', 'DN/2', 'INVOICE/9']);
});

test('an explicit manual push keeps its original snapshot when more source vouchers arrive', async () => {
  const db = setup([line('DN/1'), line('DN/2')]);
  const run = await startReceivedPush(db, { type: 'received-push', userId: 'admin' });
  await stepReceivedPush(db, run.runId);
  db.state.dispatch_lines.push(line('DN/3', { sourceKind: 'excel' }));
  const resumed = await startReceivedPush(db, { type: 'received-push', userId: 'admin' });
  assert.equal(resumed.totalVouchers, 2);
  assert.equal(resumed.runId, run.runId);
});

test('hosted automation holds review cases and attempted rows, and cannot run against a changed configured company', async t => {
  const db = setup([line('DN/2'), line('attempted', { attemptId: 'previous' })]);
  authorizeHosted(t, db);
  process.env.TALLY_COMPANY_NAME = 'Different company';
  assert.deepEqual(await runHostedReceivedPush(db), { disabled: true });
  process.env.TALLY_COMPANY_NAME = 'PARAS'; hold = true;
  const result = await runHostedReceivedPush(db);
  assert.equal(result.run.totals.held, 1);
  assert.equal(writes.length, 0);
});

test('current hosted records can post while historical processing is blocked, with independent durable queues', async t => {
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const old = line('OLD'), current = line('CURRENT', { voucherDate: today });
  const db = setup([old, current]); authorizeHosted(t, db);
  let release, started;
  const gate = new Promise(resolve => { release = resolve; });
  const waiting = new Promise(resolve => { started = resolve; });
  pauseEvaluation = async id => { if (String(id) === String(old._id)) { started(); await gate; } };
  const history = runHostedReceivedPush(db, { lane: 'HISTORY' });
  await waiting;
  try {
    const result = await runHostedReceivedPush(db, { lane: 'CURRENT' });
    assert.equal(result.run.totals.posted, 1);
    assert.deepEqual(writes, ['CURRENT']);
    assert.equal(db.state.dispatch_push_runs.find(run => run._id.endsWith(':HISTORY')).status, 'BUSY');
  } finally { release(); await history; }
  assert.deepEqual(writes, ['CURRENT', 'OLD']);
});

test('overlapping hosted triggers leave an active voucher alone instead of verifying its in-flight write', async t => {
  const db = setup([line('DN/2')]); authorizeHosted(t, db);
  let release, started;
  const gate = new Promise(resolve => { release = resolve; });
  const waiting = new Promise(resolve => { started = resolve; });
  pauseEvaluation = async () => { started(); await gate; };
  const pending = runHostedReceivedPush(db);
  await waiting;
  try {
    assert.equal((await runHostedReceivedPush(db)).busy, true);
    assert.equal(maintenanceCalls, 1);
  } finally { release(); await pending; }
  assert.deepEqual(writes, ['DN/2']);
});

test('preview uses received open lines from April, excludes attempted/changed/completed rows, and orders DNs before invoices', async () => {
  const db = setup([
    line('INV/1', { voucherTypeName: 'GST SALE', voucherDate: '2026-04-01' }), line('DN/10'), line('DN/2'), line('OLD', { voucherDate: '2026-03-31' }),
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

test('a fresh same-delivery reconciliation uses the primary-key writer without requiring a local DN allocation document', async () => {
  const row=line('INV/linked',{voucherTypeName:'GST SALE',linkedDnNos:'POPL/2/26-27',ruleResult:'same_physical_delivery',
    deliveryReconciliation:{mode:'INVOICE_ONLY',evidence:[{id:101}]},proposedPayloads:[]});
  const db=setup([row]);
  const run=await startReceivedPush(db,{userId:'admin'});
  const result=await stepReceivedPush(db,run.runId);
  assert.equal(result.totals.posted,1,result.lastResult.message);assert.deepEqual(writes,['INV/linked']);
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
    proposedPayloads: [{ ...dnPayload(), dnNo: '', invoiceNo: 'INV/7', linkedDnNos: 'POPL/2/26-27', dispatchType: 'Only for Invoice', effectiveQty: '0', dispatchQty: String(quantity), dispatchDate: '2026-04-10' }] }));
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
    assert.equal(next.totals.errors, 0, 'expected DN identity/allocation holds are not technical processing failures');
    assert.match(next.lastResult.message, /identity|quantity/);
    assert.ok(db.state.dispatch_lines.filter(row => row.voucherGuid === 'INV/7').every(row => row.processingState === 'REVIEW_REQUIRED' && row.flags.some(flag => flag.code === 'received_push_review')));
  }
});

test('a technical processing failure still counts as an error and cannot post', async () => {
  const db = setup([line('DN/1')]);
  evaluationError = new Error('ERP lookup timed out');
  const run = await startReceivedPush(db, { userId: 'admin' });
  const next = await stepReceivedPush(db, run.runId);
  assert.equal(next.totals.errors, 1);
  assert.equal(next.totals.held, 1);
  assert.equal(writes.length, 0);
});

test('a held delivery item does not suppress its independently verified clean sibling', async () => {
  const clean = line('DN/1'), blocked = line('DN/1', { sourceLineIndex: 1 });
  const db = setup([clean, blocked]);
  hold = row => String(row._id) === String(blocked._id);
  const run = await startReceivedPush(db, { userId: 'admin' });
  const next = await stepReceivedPush(db, run.runId);
  assert.equal(next.totals.posted, 1);
  assert.equal(next.totals.held, 1);
  assert.equal(next.totals.errors, 0);
  assert.deepEqual(writes, ['DN/1']);
  assert.equal(db.state.dispatch_lines[1].processingState, 'REVIEW_REQUIRED');
});

test('a linked invoice cannot post a partial allocation while a sibling remains unresolved', async () => {
  const db = invoiceSetup([50, 50]);
  const blockedId = String(db.state.dispatch_lines[2]._id);
  hold = row => String(row._id) === blockedId;
  const run = await startReceivedPush(db, { userId: 'admin' });
  const next = await stepReceivedPush(db, run.runId);
  assert.equal(next.totals.posted, 0);
  assert.equal(next.totals.held, 2);
  assert.equal(writes.length, 0);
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
  const transactions = [{ ...dnPayload(), id: 101, isBillable: false, isAdhoc: false }];
  const realServices = {
    dispatchWritesEnabled: () => true,
    dispatchWriteMode: () => 'legacy-batch',
    appendDispatchAudit: async () => {},
    listDispatchTransactions: async () => transactions,
    getDispatchTransactionById: async id => structuredClone(transactions.find(tx => Number(tx.id) === Number(id))),
    getDispatchTransaction: async () => null,
    lookupCandidatesForLine: async () => ({ orders: [{ id: 1, jobCardNo: 100, itemName: 'Science 8', partyName: 'School', pendingQty: 0, orderQty: 100 }], jobCards: [], jobEntries: [] }),
    checkDispatchDuplicate: async () => ({ challanExists: true, invoiceExists: false }),
    verifyDispatchPayloads: async (payloads, options) => {
      const verified = payloads.map(payload => transactions.find(tx => transactionMatchesPayload(tx, payload, options))).filter(Boolean);
      return { complete: verified.length === payloads.length, verified, missing: payloads.filter(payload => !transactions.some(tx => transactionMatchesPayload(tx, payload, options))) };
    },
    patchDispatchTransaction: async (id, patch) => Object.assign(transactions.find(tx => tx.id === id), patch),
    recordDispatchPayloads: async payloads => { sent++; transactions.push(...payloads.map(payload => ({ ...payload, id: 102 }))); return { status: 200 }; },
  };
  db.state.dispatch_lines[1].jobReference = '100';
  db.state.dispatch_lines[1].rate = '2';
  db.state.dispatch_lines[1].amount = '200';
  const actual = await applicationModule('src/lib/dispatch-received-push.js', realServices, new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));
  const run = await actual.startReceivedPush(db, { userId: 'admin' });
  const result = await actual.stepReceivedPush(db, run.runId);
  assert.equal(result.totals.posted, 1, result.lastResult.message);
  assert.equal(sent, 0);
  assert.equal(transactions.length, 1);
  assert.equal(transactions[0].dnNo, 'POPL/2/26-27');
  assert.equal(transactions[0].invoiceNo, 'INV/7');
  assert.equal(transactions[0].dispatchType, 'Invoice');
  assert.equal(transactions[0].dispatchDate, '2026-04-01');
  assert.equal(transactions[0].effectiveQty, '100');
  assert.equal(transactions[0].isBillable, true);
  assert.equal(db.state.dispatch_lines[1].reportOnly, true);
});


test('automatic backfill posts clean scoped vouchers without starting a manual push', async () => {
  const db = setup([line('dn', { bridgeId: 'bridge-a', syncMode: 'BACKFILL', reportOnly: false }),
    line('other', { bridgeId: 'bridge-b' }), line('current', { bridgeId: 'bridge-a', syncMode: 'LIVE' })]);
  const scope = { bridgeId: 'bridge-a', companyKey: 'paras', syncMode: { $ne: 'LIVE' } };
  const result = await runAutomaticReceivedPush(db, scope);
  assert.equal(result.run.status, 'COMPLETED');
  assert.deepEqual(writes, ['dn']);
  assert.equal(db.state.dispatch_push_runs[0]._id, 'automatic:bridge-a:paras');
  assert.equal(db.state.dispatch_lines.find(row => row.voucherGuid === 'current').processingState, 'UNPROCESSED');
  assert.equal(evaluations[0].strictDocument, true);
  const repeat = await runAutomaticReceivedPush(db, scope);
  assert.equal(repeat.run.runId, result.run.runId);
  assert.deepEqual(writes, ['dn'], 'Completed vouchers cannot be resent on a later worker tick');
});

test('automatic queue preserves the server write switch and skips recently held rows', async () => {
  const db = setup([line('held', { bridgeId: 'bridge-a', syncMode: 'BACKFILL', reportOnly: false, processingState: 'REVIEW_REQUIRED', evaluatedAt: new Date() })]);
  const scope = { bridgeId: 'bridge-a', companyKey: 'paras' };
  enabled = false;
  assert.deepEqual(await runAutomaticReceivedPush(db, scope), { disabled: true });
  enabled = true;
  assert.deepEqual(await runAutomaticReceivedPush(db, scope), { run: null });
  assert.equal(evaluations.length, 0);
  assert.equal(writes.length, 0);
  db.state.dispatch_lines[0].evaluatedAt = new Date(Date.now() - 6 * 60_000);
  hold = true;
  const held = await runAutomaticReceivedPush(db, scope);
  assert.equal(held.run.totals.held, 1);
  assert.equal(writes.length, 0);
});

test('an interrupted automatic worker resumes its snapshot after the lock deadline', async () => {
  const db = setup([line('dn', { bridgeId: 'bridge-a', syncMode: 'BACKFILL', reportOnly: false })]);
  const scope = { bridgeId: 'bridge-a', companyKey: 'paras' };
  const run = await startReceivedPush(db, { userId: 'bridge-a' }, { key: 'automatic:bridge-a:paras', scope, automatic: true });
  Object.assign(db.state.dispatch_push_runs[0], { status: 'BUSY', updatedAt: new Date(Date.now() - 11 * 60_000) });
  const recovered = await runAutomaticReceivedPush(db, scope);
  assert.equal(recovered.run.runId, run.runId);
  assert.equal(recovered.run.status, 'COMPLETED');
  assert.deepEqual(writes, ['dn']);
});


test('automatic backfill never selects explicit report-only reconciliations', async () => {
  const db = setup([line('report', { bridgeId: 'bridge-a' }), line('report-backfill', { bridgeId: 'bridge-a', syncMode: 'BACKFILL' })]);
  const result = await runAutomaticReceivedPush(db, { bridgeId: 'bridge-a', companyKey: 'paras' });
  assert.equal(result.run, null);
  assert.deepEqual(writes, []);
  assert.equal(evaluations.length, 0);
});

test('a source-held linked invoice sibling cannot be silently excluded from its allocation', async () => {
  const db = invoiceSetup([50, 50]);
  db.state.dispatch_lines[2].reviewHold = { importId: 'source-review' };
  db.state.dispatch_lines[2].tallyJsonEvidence = { references: { allocationRequired: true } };
  const run = await startReceivedPush(db, { userId: 'admin' });
  const next = await stepReceivedPush(db, run.runId);
  assert.equal(next.totals.posted, 0);
  assert.equal(writes.length, 0);
  assert.ok(db.state.dispatch_lines[2].reviewHold);
});

test('automatic admission retries an old technical DN failure before later invoices in the same run', async () => {
  const failed = line('failed-dn', { processingState: 'ERROR', evaluatedAt: new Date(Date.now() - 10 * 60_000),
    flags: [{ code: 'integration_not_configured', severity: 'technical', reason: 'Unauthorized' }] });
  const invoice = line('later-invoice', { voucherTypeName: 'GST SALE' });
  const db = setup([failed, invoice]);
  const started = await startReceivedPush(db, { type: 'system' }, { key: 'technical-retry', automatic: true });
  const stored = db.state.dispatch_push_runs[0];
  stored.cursor = 1;
  const prefix = structuredClone(stored.queue[0]);
  const admitted = await startReceivedPush(db, { type: 'system' }, { key: 'technical-retry', automatic: true });
  assert.equal(admitted.totalVouchers, 3);
  assert.deepEqual(stored.queue[0], prefix);
  assert.equal(stored.queue[1].voucherGuid, 'failed-dn');
  assert.equal(stored.queue[1].technicalRetry, 1);
  const result = await stepReceivedPush(db, started.runId, 'technical-retry');
  assert.equal(result.lastResult.voucherNumber, 'failed-dn');
  assert.equal(result.totals.posted, 1);
  assert.deepEqual(writes, ['failed-dn']);
});

test('retry preview excludes uncertain writes, recently checked errors and known ERP identities', async () => {
  const stale = { processingState: 'ERROR', evaluatedAt: new Date(Date.now() - 10 * 60_000),
    flags: [{ code: 'integration_not_configured', severity: 'technical', reason: 'Read timed out' }] };
  const db = setup([line('safe', stale), line('attempted', { ...stale, attemptId: 'pending-write' }),
    line('recent', { ...stale, evaluatedAt: new Date() }), line('known', { ...stale, erpTransactionId: 123 }),
    line('review', { ...stale, processingState: 'REVIEW_REQUIRED', flags: [{ code: 'qty_exceeds_pending', severity: 'block' }] })]);
  const preview = await receivedPushPreview(db, { automatic: true });
  assert.deepEqual(preview.queue.filter(row => row.retryableTechnical).map(row => row.voucherGuid), ['safe']);
  assert.ok(!preview.queue.some(row => ['attempted', 'recent'].includes(row.voucherGuid)));
  assert.ok(!preview.queue.find(row => row.voucherGuid === 'known').retryableTechnical);
  const manual = await receivedPushPreview(db);
  assert.ok(manual.queue.every(row => !row.retryableTechnical));
});

test('a source-held voucher reports the missing source detail instead of asking for already granted approval', async () => {
  const db = setup([line('missing-quantity', { quantity: null, quantityRole: 'physical_item' })]);
  const run = await startReceivedPush(db, { type: 'user', userId: 'reviewer' });
  const result = await stepReceivedPush(db, run.runId);
  assert.equal(result.totals.posted, 0);
  assert.match(result.lastResult.message, /Physical quantity/);
  assert.doesNotMatch(result.lastResult.message, /explicit posting approval/);
  assert.equal(writes.length, 0);
});

test('a thrown pre-write ERP failure stays technical and is retried ahead of invoices after cooldown', async () => {
  const dn = line('failed-read'), invoice = line('next-invoice', { voucherTypeName: 'GST SALE' });
  const db = setup([dn, invoice]);
  evaluationError = Object.assign(Error('ERP list total changed during pagination'), { code: 'ERP_LIST_INCOMPLETE' });
  const run = await startReceivedPush(db, { type: 'system' }, { key: 'caught-read-retry', automatic: true });
  await stepReceivedPush(db, run.runId, 'caught-read-retry');
  const failed = db.state.dispatch_lines.find(row => row.voucherGuid === 'failed-read');
  assert.equal(failed.processingState, 'ERROR');
  assert.equal(failed.flags[0].severity, 'technical');
  assert.match(failed.lastTechnicalError, /total changed/);
  assert.equal(writes.length, 0);
  failed.evaluatedAt = new Date(Date.now() - 6 * 60_000);
  evaluationError = null;
  const resumed = await startReceivedPush(db, { type: 'system' }, { key: 'caught-read-retry', automatic: true });
  assert.equal(resumed.totalVouchers, 3);
  const checked = await stepReceivedPush(db, run.runId, 'caught-read-retry');
  assert.equal(checked.lastResult.voucherNumber, 'failed-read');
  assert.deepEqual(writes, ['failed-read']);
});

test('business holds and unknown ERP writes cannot become retryable technical failures', async () => {
  for (const error of [Object.assign(Error('Linked DN quantities differ'), { code: 'DISPATCH_REVIEW_HOLD' }),
    Object.assign(Error('ERP write result unknown'), { code: 'DISPATCH_TIMEOUT', unknownOutcome: true })]) {
    const db = setup([line('held')]);
    evaluationError = error;
    const run = await startReceivedPush(db, { type: 'user', userId: 'reviewer' });
    await stepReceivedPush(db, run.runId);
    assert.equal(db.state.dispatch_lines[0].processingState, 'REVIEW_REQUIRED');
    assert.equal(db.state.dispatch_lines[0].flags[0].severity, 'block');
    assert.equal(db.state.dispatch_lines[0].lastTechnicalError, '');
    assert.equal(writes.length, 0);
  }
});
