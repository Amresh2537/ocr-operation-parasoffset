import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';

let writes = 0, verificationReads = 0, pauseAudit, beforeVerification, enabled = true, verificationOptions = [];
const payload = { challanNo: '110', invoiceNo: '772/2026-27', jobCardNo: 900,
  itemName: 'KING QUEEN', partyName: 'School', dispatchOrderId: 900, dispatchQty: '100' };
const services = {
  listDispatchOrders: async ({ jobCardNo }) => [{ id: Number(jobCardNo), jobCardNo, itemName: 'KING QUEEN', partyName: 'School', orderQty: '1000', pendingQty: '1000' }],
  listDispatchTransactions: async () => [],
  dispatchWritesEnabled: () => enabled,
  dispatchWriteMode: () => 'legacy-batch',
  checkDispatchDuplicate: async () => null,
  verifyDispatchPayloads: async (payloads, options) => {
    verificationOptions.push(options);
    verificationReads++;
    if (beforeVerification) await beforeVerification();
    return writes ? { complete: true, verified: payloads.map((item, index) => ({ ...item, id: index + 1 })), missing: [] }
      : { complete: false, verified: [], missing: payloads };
  },
  recordDispatchPayloads: async () => { writes++; return { status: 200 }; },
  appendDispatchAudit: async (_db, _line, audit) => {
    if (audit.outcome === 'POSTED' && pauseAudit) await pauseAudit();
  },
};
const { postDispatchVoucher, runDispatchMaintenance } = await applicationModule('src/lib/dispatch-processing.js', services,
  new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));

function setup() {
  writes = 0; verificationReads = 0; pauseAudit = null; beforeVerification = null; enabled = true; verificationOptions = [];
  const lines = [0, 1].map(index => ({ _id: new ObjectId(), companyKey: 'paras', voucherGuid: '772',
    sourcePresent: true, sourceLineIndex: index, processingState: 'READY_TO_POST', version: 1,
    syncMode: 'LIVE', reportOnly: false, partyName: 'School', proposedPayloads: [{ ...payload, jobCardNo: 900 + index, dispatchOrderId: 900 + index }] }));
  return memorySaveDb({ dispatch_lines: lines, dispatch_documents: [{ companyKey: 'paras', voucherGuid: '772' }] });
}

test('voucher lock remains held until every line outcome and audit is persisted', async () => {
  const db = setup();
  let reached, release;
  const waiting = new Promise(resolve => { reached = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  pauseAudit = async () => { reached(); await gate; };
  const posting = postDispatchVoucher(db, 'paras', '772');
  try {
    await waiting;
    assert.ok(db.state.dispatch_documents[0].writeLock, 'settlement must retain the voucher lock');
  } finally { release(); await posting; }
  assert.equal(db.state.dispatch_documents[0].writeLock, undefined);
  assert.ok(db.state.dispatch_lines.every(line => line.processingState === 'POSTED'));
  assert.equal(writes, 1);
});

for (const state of ['POSTING', 'VERIFICATION_REQUIRED']) {
  test(`voucher cannot write another line while a sibling is ${state}`, async () => {
    const db = setup();
    db.state.dispatch_lines[1].processingState = state;
    await assert.rejects(postDispatchVoucher(db, 'paras', '772'), /verif|progress/i);
    assert.equal(writes, 0);
    assert.equal(verificationReads, 0);
    assert.equal(db.state.dispatch_lines[0].processingState, 'READY_TO_POST');
  });
}

test('each ready line must have its own payload even if another line has a split', async () => {
  const db = setup();
  db.state.dispatch_lines[0].proposedPayloads.push({ ...payload, dispatchQty: '50' });
  db.state.dispatch_lines[1].proposedPayloads = [];
  await assert.rejects(postDispatchVoucher(db, 'paras', '772'), /payload.*missing/i);
  assert.equal(writes, 0);
  assert.ok(db.state.dispatch_lines.every(line => line.processingState === 'READY_TO_POST'));
});

test('report-only posting needs a server-claimed push run for this exact voucher', async () => {
  const db = setup();
  db.state.dispatch_lines.forEach(row => { row.reportOnly = true; row.syncMode = 'RECONCILIATION'; });
  await assert.rejects(postDispatchVoucher(db, 'paras', '772'), /report-only/i);
  await assert.rejects(postDispatchVoucher(db, 'paras', '772', { receivedPushRunId: 'forged' }), /not authorized/i);
  db.state.dispatch_push_runs = [{ _id: 'received-push', runId: 'approved', status: 'BUSY', cursor: 0, queue: [{ companyKey: 'paras', voucherGuid: '772' }] }];
  await postDispatchVoucher(db, 'paras', '772', { receivedPushRunId: 'approved' });
  assert.equal(writes, 1);
  assert.ok(db.state.dispatch_lines.every(row => row.reportOnly && row.syncMode === 'RECONCILIATION' && row.processingState === 'POSTED'));
  assert.ok(verificationOptions.every(options => options.strictDocument === true));
});

test('a valid received-push authorization cannot bypass the server write switch', async () => {
  const db = setup(); enabled = false;
  db.state.dispatch_push_runs = [{ _id: 'received-push', runId: 'approved', status: 'BUSY', cursor: 0, queue: [{ companyKey: 'paras', voucherGuid: '772' }] }];
  await assert.rejects(postDispatchVoucher(db, 'paras', '772', { receivedPushRunId: 'approved' }), /writes are disabled/i);
  assert.equal(writes, 0);
});

test('stopping hosted automation during duplicate lookup prevents the ERP request and releases unsent intents', async t => {
  const db = setup();
  const previous = process.env.TALLY_COMPANY_NAME;
  process.env.TALLY_COMPANY_NAME = 'PARAS';
  t.after(() => { if (previous === undefined) delete process.env.TALLY_COMPANY_NAME; else process.env.TALLY_COMPANY_NAME = previous; });
  db.state.dispatch_lines.forEach(row => { row.reportOnly = true; });
  const policy = { _id: 'received-automation', companyKey: 'paras', enabled: true, generation: 'g1' };
  db.state.dispatch_settings = [policy];
  db.state.dispatch_push_runs = [{ _id: 'automatic-received:paras:CURRENT', runId: 'approved', status: 'BUSY', cursor: 0,
    actor: { type: 'automatic-received', generation: 'g1', companyKey: 'paras' }, queue: [{ companyKey: 'paras', voucherGuid: '772' }] }];
  beforeVerification = async () => { policy.enabled = false; };
  const result = await postDispatchVoucher(db, 'paras', '772', { receivedPushRunId: 'approved', receivedPushKey: 'automatic-received:paras:CURRENT' });
  assert.equal(writes, 0);
  assert.ok(result.every(row => row.processingState === 'READY_TO_POST' && !row.attemptId));
  assert.equal(db.state.dispatch_documents[0].writeLock, undefined);
});


test('maintenance selects April onwards by document date and backs off unresolved retries', async () => {
  enabled = true;
  const queries = [];
  const db = { collection() { return { find(filter) {
    const query = { filter }; queries.push(query);
    return { sort(value) { query.sort = value; return this; }, limit() { return this; }, project() { return this; }, async toArray() { return []; } };
  } }; } };
  await runDispatchMaintenance(db);
  for (const query of [queries[0], queries[2]]) {
    assert.equal(query.filter.voucherDate.$gte, '2026-04-01');
    assert.equal(query.sort.voucherDate, 1);
    assert.equal(query.sort.updatedAt, undefined);
  }
  const retry = queries[0].filter.$and[0].$or;
  assert.ok(retry.some(part => part.processingState === 'UNPROCESSED'));
  assert.ok(retry.some(part => part.evaluatedAt?.$lt instanceof Date));
});
