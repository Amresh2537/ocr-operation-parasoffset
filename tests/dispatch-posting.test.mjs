import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { saveStandingInstruction } from '../src/lib/dispatch-standing-instructions.mjs';
import { dispatchAiSourceSignature } from '../src/lib/dispatch-ai-policy.mjs';
import { transactionMatchesPayload } from '../src/lib/dispatch-rules.mjs';
import { previousYearJobProof } from '../src/lib/dispatch-fiscal-year.mjs';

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

test('1521 posts only the pending previous-year book when its saved siblings also have invoice 2776 records', async () => {
  const db = setup(), selected = db.state.dispatch_lines[0], sibling = db.state.dispatch_lines[1];
  Object.assign(selected, { voucherNumber: 'POPL/1521/26-27', voucherTypeName: 'Delivery Challan', voucherDate: '2026-12-07',
    challanNo: '2308', jobReference: '1769', serialReference: '3436', itemName: 'PRINTED BOOKS', quantity: 1113,
    description: 'DOT TO DOT COLOURING BOOK LEVEL 1\nISBN:- 9789385273209\nJOB:- 1769', partyName: 'Om Book International',
    reportOnly: true, sourceFingerprint: 'source-1521' });
  const entry = { id: 3709, jobNo: 1769, jobCardId: null, serialNumber: 3436, date: '28/01/2026', qty: '3,000',
    itemName: 'DO TO DOT COLOURING BOOK LEVEL 1 (OM-25-POR-4121)', itemCode: '9789385273209', partyName: 'OM BOOKS INTERNATIONAL' };
  const actor = { type: 'user', userId: 'reviewer' };
  selected.overrides = { previousYearJob: previousYearJobProof(selected, [entry], entry.id, actor) };
  const saved = { id: 4313, challanNo: '2308', dispatchDate: '2026-12-07', dispatchType: 'Delivery Note',
    invoiceNo: '', dnNo: 'POPL/1521/26-27', jobCardNo: 1023, jobCardId: 1107, dispatchOrderId: 2131,
    itemName: '101 MORAL STORIES (PAPERBACK EDITION)', itemCode: '9789353765965', dispatchQty: '750', effectiveQty: '750',
    partyName: entry.partyName, isAdhoc: false };
  Object.assign(sibling, { processingState: 'POSTED', erpTransactionId: 4313, proposedPayloads: [], writePayloads: [saved] });
  const transactions = [saved, { ...saved, id: 4315, invoiceNo: '2776/2026-27', dnNo: '', dispatchType: 'Invoice' }];
  const { postDispatchLine } = await applicationModule('src/lib/dispatch-processing.js', {
    ...services, getDispatchTransaction: async () => null,
    lookupCandidatesForLine: async () => ({ orders: [], jobCards: [], jobEntries: [entry] }),
    listDispatchOrders: async () => [], findFmsEntries: async () => [entry],
    readDispatchItemBalance: async () => ({ dispatchedQty: 0, pendingQty: '3000' }),
    checkDispatchDuplicate: async () => ({ challanExists: true, dnExists: true }),
    listDispatchTransactions: async () => transactions,
    verifyDispatchPayloads: async (payloads, options) => {
      const verified = payloads.map(item => transactions.find(row => transactionMatchesPayload(row, item, options))).filter(Boolean);
      return { complete: verified.length === payloads.length, verified, missing: payloads.filter(item => !transactions.some(row => transactionMatchesPayload(row, item, options))) };
    },
    recordDispatchPayloads: async payloads => {
      writes++; assert.equal(payloads.length, 1);
      assert.equal(payloads[0].jobCardNo, 1769); assert.equal(payloads[0].dispatchQty, '1113');
      transactions.push(...payloads.map(item => ({ ...item, id: 5000 })));
      return { status: 200 };
    },
  }, new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));
  const result = await postDispatchLine(db, selected._id, { actor, expectedVersion: 1, manualPost: true });
  assert.equal(result.processingState, 'POSTED');
  assert.equal(writes, 1);
  assert.equal(sibling.erpTransactionId, 4313);
  assert.equal(transactions[1].id, 4315);
  assert.ok(!result.flags.some(flag => flag.code === 'multi_chalan_dedup_gap'));
  await postDispatchLine(db, selected._id, { actor, expectedVersion: result.version, manualPost: true });
  assert.equal(writes, 1, 'A repeated click must not post the book twice');
});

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

test('final ERP write honors the selected row quantity approval and sends the full physical quantity as adhoc', async () => {
  const db = setup();
  db.state.dispatch_lines = [db.state.dispatch_lines[0]];
  const selected = db.state.dispatch_lines[0];
  selected.overrides = { confirmQuantityException: true, note: 'User reviewed invoice 2654 and confirmed the actual dispatch.' };
  selected.proposedPayloads[0].dispatchQty = '26400';
  selected.proposedPayloads[0].effectiveQty = '26400';
  let sent;
  const { postDispatchVoucher: post } = await applicationModule('src/lib/dispatch-processing.js', {
    ...services,
    listDispatchOrders: async () => [{ id: 900, jobCardNo: 900, itemName: 'KING QUEEN', partyName: 'School', orderQty: '30000', pendingQty: '23704' }],
    recordDispatchPayloads: async payloads => { sent = payloads; writes++; return { status: 200 }; },
  }, new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));
  await post(db, 'paras', '772');
  assert.equal(sent[0].dispatchQty, '26400');
  assert.equal(sent[0].effectiveQty, '26400');
  assert.equal(sent[0].isAdhoc, true);
  assert.equal(selected.postingRuleAudit[0].manualQuantityException, true);
  assert.equal(selected.processingState, 'POSTED');
});

test('a quantity approval on one row cannot waive capacity for an unapproved sibling allocation', async () => {
  const db = setup();
  db.state.dispatch_lines[0].overrides = { confirmQuantityException: true };
  for (const line of db.state.dispatch_lines) line.proposedPayloads = [{ ...payload, dispatchQty: '600', effectiveQty: '600' }];
  await postDispatchVoucher(db, 'paras', '772');
  assert.equal(writes, 0);
  assert.ok(db.state.dispatch_lines.every(line => line.processingState !== 'POSTED'));
});

test('a new standing instruction blocks a cached ready write immediately and disabling it permits the next attempt', async () => {
  const db = setup();
  db.state.dispatch_lines = [db.state.dispatch_lines[0]];
  const selected = db.state.dispatch_lines[0];
  const input = { companyKey: 'paras', ruleId: 'require-client-po', version: 0, active: true, mode: 'enforced',
    instruction: 'Require a PO for this client.', conditions: [{ field: 'partyName', operator: 'equals', value: 'School' }],
    actions: [{ kind: 'require_fields', target: 'source', fields: ['poNumber'], message: 'Client PO required.' }], note: 'User taught this rule' };
  await saveStandingInstruction(db, input, { type: 'mcp', userId: 'owner' });
  await postDispatchVoucher(db, 'paras', '772');
  assert.equal(writes, 0);
  assert.equal(selected.processingState, 'REVIEW_REQUIRED');
  assert.match(selected.flags[0].reason, /Client PO required/);
  assert.equal(selected.attemptId, null);
  await saveStandingInstruction(db, { ...input, version: 1, active: false }, { type: 'mcp', userId: 'owner' });
  selected.processingState = 'READY_TO_POST';
  await postDispatchVoucher(db, 'paras', '772');
  assert.equal(writes, 1);
  assert.equal(selected.processingState, 'POSTED');
});

test('final write enforces optional-field omissions and records the exact instruction version', async () => {
  const db = setup();
  db.state.dispatch_lines = [db.state.dispatch_lines[0]];
  const selected = db.state.dispatch_lines[0];
  selected.proposedPayloads[0].poNo = 'PRIVATE-PO';
  await saveStandingInstruction(db, { companyKey: 'paras', ruleId: 'withhold-po', version: 0, active: true, mode: 'enforced',
    instruction: 'Do not send the PO to ERP for this customer.', conditions: [],
    actions: [{ kind: 'omit_fields', fields: ['poNo'] }], note: 'Explicit user instruction' }, { type: 'mcp', userId: 'owner' });
  await postDispatchVoucher(db, 'paras', '772');
  assert.equal(writes, 1);
  assert.equal(selected.proposedPayloads[0].poNo, undefined);
  assert.deepEqual(selected.appliedStandingInstructions, [{ ruleId: 'withhold-po', version: 1, companyKey: 'paras' }]);
});

function authorizeAi(db, row) {
  db.state.dispatch_settings = [{ _id: 'ai-fallback', enabled: true, autoPost: true, companyKey: 'paras', generation: 'ai-generation' }];
  db.state.dispatch_ai_reviews = [{ _id: 'ai-review', status: 'READY_TO_POST', companyKey: 'paras', lineId: row._id,
    generation: 'ai-generation', approvedSourceSignature: dispatchAiSourceSignature(row), authorizedUntil: new Date(Date.now() + 60000) }];
  return { actor: { type: 'automatic-ai-review', userId: 'owner', reviewId: 'ai-review', generation: 'ai-generation' }, expectedLineId: row._id, expectedVersion: row.version };
}

test('AI authorization posts only its own reviewed item with strict verification while the general queue stays off', async () => {
  const db = setup(), selected = db.state.dispatch_lines[0];
  selected.reportOnly = true;
  const options = authorizeAi(db, selected);
  await postDispatchVoucher(db, 'paras', '772', options);
  assert.equal(writes, 1);
  assert.equal(selected.processingState, 'POSTED');
  assert.equal(db.state.dispatch_lines[1].processingState, 'READY_TO_POST');
  assert.ok(verificationOptions.every(value => value.strictDocument));
});

test('forged, stale, expired and disabled AI authorizations cannot permit ERP writes', async () => {
  for (const change of [db => { db.state.dispatch_ai_reviews = []; }, db => { db.state.dispatch_settings[0].enabled = false; },
    db => { db.state.dispatch_ai_reviews[0].authorizedUntil = new Date(0); }, db => { db.state.dispatch_lines[0].quantity = 999; }]) {
    const db = setup(), options = authorizeAi(db, db.state.dispatch_lines[0]);
    change(db);
    await assert.rejects(postDispatchVoucher(db, 'paras', '772', options), /authorization/);
    assert.equal(writes, 0);
  }
});

test('turning AI fallback off during fresh duplicate reads prevents the ERP request and releases the intent', async () => {
  const db = setup(), options = authorizeAi(db, db.state.dispatch_lines[0]);
  beforeVerification = async () => { db.state.dispatch_settings[0].enabled = false; };
  await postDispatchVoucher(db, 'paras', '772', options);
  assert.equal(writes, 0);
  assert.equal(db.state.dispatch_lines[0].attemptId, null);
  assert.equal(db.state.dispatch_lines[0].processingState, 'REVIEW_REQUIRED');
});

test('an ERP zero-value invoice response stays unverified and is never reposted to fix its amount', async () => {
  const db = setup();
  db.state.dispatch_lines = [db.state.dispatch_lines[0]];
  const selected = db.state.dispatch_lines[0];
  selected.proposedPayloads[0] = { ...selected.proposedPayloads[0], effectiveQty: '100', dispatchType: 'Invoice', rate: '48', jobValue: '4800.00', orderQty: '1000' };
  const ledger = [];
  const { postDispatchVoucher: post } = await applicationModule('src/lib/dispatch-processing.js', {
    ...services,
    recordDispatchPayloads: async payloads => { writes++; ledger.push(...payloads.map(payload => ({ ...payload, id: 1, jobValue: '0' }))); return { status: 200 }; },
    verifyDispatchPayloads: async (payloads, options) => ({ complete: payloads.every(payload => ledger.some(tx => transactionMatchesPayload(tx, payload, options))),
      verified: ledger.filter(tx => payloads.some(payload => transactionMatchesPayload(tx, payload, options))), missing: payloads }),
  }, new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));
  await post(db, 'paras', '772', { actor: { type: 'user', userId: 'reviewer', displayName: 'Reviewer A' } });
  assert.equal(writes, 1);
  assert.equal(selected.processingState, 'VERIFICATION_REQUIRED');
  assert.equal(selected.writePayloads[0].orderQty, undefined);
  assert.equal(selected.writePayloads[0].createdBy, 'OCR manual | Reviewer A');
  assert.match(selected.writePayloads[0].remarks, /OCR attempt=/);
  assert.equal(selected.postingProvenance.actorId, 'reviewer');
  await assert.rejects(post(db, 'paras', '772'), /verif|progress/i);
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


test('explicit manual save authorizes historical data and posts only the selected item', async () => {
  const db = setup();
  db.state.dispatch_lines.forEach(row => { row.reportOnly = true; row.syncMode = 'RECONCILIATION'; });
  const selected = db.state.dispatch_lines[0];
  const result = await postDispatchVoucher(db, 'paras', '772', { actor: { type: 'user', userId: 'reviewer' },
    manualPost: true, expectedLineId: selected._id, expectedVersion: 1 });
  assert.equal(writes, 1);
  assert.equal(result.length, 1);
  assert.equal(selected.processingState, 'POSTED');
  assert.equal(db.state.dispatch_lines[1].processingState, 'READY_TO_POST');
  assert.ok(verificationOptions.every(options => options.strictDocument === true));
});

test('manual historical save retains login, version, source hold and write-enable guards', async () => {
  for (const scenario of ['login', 'version', 'source', 'disabled']) {
    const db = setup(), selected = db.state.dispatch_lines[0];
    selected.reportOnly = true;
    const options = { manualPost: true, actor: { type: 'user', userId: 'reviewer' }, expectedLineId: selected._id, expectedVersion: 1 };
    if (scenario === 'login') options.actor = { type: 'system' };
    if (scenario === 'version') options.expectedVersion = 0;
    if (scenario === 'source') selected.reviewHold = { importId: 'pending' };
    if (scenario === 'disabled') enabled = false;
    await assert.rejects(postDispatchVoucher(db, 'paras', '772', options));
    assert.equal(writes, 0, scenario);
  }
});

test('manual save rechecks a previously ready item and reports missing required data without writing', async () => {
  const db = setup(), selected = db.state.dispatch_lines[0];
  Object.assign(selected, { voucherNumber: '772/2026-27', voucherTypeName: 'GST SALE', voucherDate: '2026-11-24',
    challanNo: '110', jobReference: '900', itemName: 'KING QUEEN', quantity: 0, reportOnly: true });
  let lookups = 0;
  const { postDispatchLine } = await applicationModule('src/lib/dispatch-processing.js', {
    ...services, getDispatchTransaction: async () => null,
    lookupCandidatesForLine: async () => { lookups++; return { orders: [], jobCards: [], jobEntries: [] }; },
  }, new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));
  await assert.rejects(postDispatchLine(db, String(selected._id), { manualPost: true,
    actor: { type: 'user', userId: 'reviewer' }, expectedVersion: 1 }), error => {
    assert.equal(error.status, 409);
    assert.ok(error.issues.some(issue => /quantity/i.test(issue)), JSON.stringify(error.issues));
    return true;
  });
  assert.equal(lookups, 1, 'cached READY_TO_POST must not bypass a fresh evaluation');
  assert.equal(writes, 0);
});

test('rechecking a ready row uses the unique FY/JC/S.No ERP buyer for posting', async () => {
  const db = setup(), selected = db.state.dispatch_lines[0];
  db.state.dispatch_lines = [selected];
  Object.assign(selected, { voucherNumber: '2668/2026-27', voucherTypeName: 'GST SALE', voucherDate: '2026-11-24',
    challanNo: '110', jobReference: '900', serialReference: '101', itemName: 'KING QUEEN', description: 'KING QUEEN',
    quantity: 100, partyName: 'School (U.P)', reportOnly: true });
  const entry = { id: 1, jobNo: 900, serialNumber: 101, jobCardId: 100, itemName: 'KING QUEEN', partyName: 'School', qty: 1000 };
  const { postDispatchLine } = await applicationModule('src/lib/dispatch-processing.js', {
    ...services, getDispatchTransaction: async () => null,
    lookupCandidatesForLine: async () => ({ orders: await services.listDispatchOrders({ jobCardNo: 900 }), jobCards: [], jobEntries: [entry] }),
  }, new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));
  const posted = await postDispatchLine(db, String(selected._id), { actor: { type: 'user', userId: 'reviewer' }, expectedVersion: 1, manualPost: true });
  assert.equal(posted.processingState, 'POSTED');
  assert.ok(!posted.flags.some(flag => flag.code === 'party_name_mismatch'));
  assert.equal(posted.writePayloads[0].partyName, entry.partyName);
  assert.equal(selected.partyName, 'School (U.P)');
  assert.equal(writes, 1);
});

test('manual Save submits verified FMS directly without selecting or creating any dispatch order', async () => {
  const db = setup(), selected = db.state.dispatch_lines[0];
  db.state.dispatch_lines = [selected];
  Object.assign(selected, { voucherNumber: '772/2026-27', voucherTypeName: 'GST SALE', voucherDate: '2026-11-24',
    challanNo: '110', jobReference: '900', serialReference: '101', itemName: 'KING QUEEN', description: 'KING QUEEN', quantity: 100, reportOnly: true });
  const entry = { id: 1, jobNo: 900, serialNumber: 101, jobCardId: 100, itemName: 'KING QUEEN', partyName: 'School', qty: 1000 };
  const { postDispatchLine } = await applicationModule('src/lib/dispatch-processing.js', {
    ...services, getDispatchTransaction: async () => null,
    lookupCandidatesForLine: async () => ({ orders: [], jobCards: [], jobEntries: [entry] }),
    listDispatchOrders: async () => [], findFmsEntries: async () => [entry],
    createDispatchOrder: async () => assert.fail('Submitting an FMS item must not create an order'),
  }, new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));
  const result = await postDispatchLine(db, String(selected._id), { actor: { type: 'user', userId: 'reviewer' }, expectedVersion: 1, manualPost: true });
  assert.equal(result.processingState, 'POSTED');
  assert.equal(result.proposedPayloads[0].dispatchOrderId, undefined);
  assert.equal(result.proposedPayloads[0]._fmsAllocation.id, 1);
  assert.equal(result.proposedPayloads[0].orderQty, '1000');
  assert.equal(writes, 1);
  assert.equal(db.state.dispatch_documents[0].writeLock, undefined);
});

test('3085 posts once with a challan warning while a manually posted sibling and other invoices stay unchanged', async () => {
  const db = setup(), selected = db.state.dispatch_lines[0], sibling = db.state.dispatch_lines[1];
  Object.assign(selected, { voucherNumber: '2598/2026-27', voucherTypeName: 'GST SALE', voucherDate: '2026-11-20',
    challanNo: '1985, 1986', jobReference: '1610', serialReference: '3073', itemName: 'SHEETS',
    description: '25X36/150\nS.No 3073, JOB:- 1610', quantity: 10000, rate: 6.97, amount: 69700,
    partyName: 'SURBHI AGENCIES', reportOnly: true, overrides: { values: { serialReference: '3085' } } });
  const saved = { id: 3867, challanNo: '1985, 1986', invoiceNo: '2598/2026-27', dispatchType: 'Invoice',
    dispatchDate: '2026-11-20', jobCardNo: 1610, itemName: '20X30/150', dispatchQty: '6000', effectiveQty: '6000',
    rate: '4.65', jobValue: '27900', partyName: selected.partyName };
  Object.assign(sibling, { processingState: 'POSTED', erpTransactionId: 3867, proposedPayloads: [], writePayloads: [saved] });
  const transactions = [saved, { ...saved, id: 3869, invoiceNo: '2584/2026-27', jobCardNo: 399,
    itemName: 'Set-81_Budhsen 25 Cavity', dispatchQty: '600', effectiveQty: '600' }];
  const entry = { id: 18293, jobNo: 1610, jobCardId: 1711, serialNumber: 3085, date: '19/11/2026',
    itemName: '25 x 36/ 150', partyName: selected.partyName, qty: '10000' };
  const { postDispatchLine } = await applicationModule('src/lib/dispatch-processing.js', {
    ...services, getDispatchTransaction: async () => null,
    lookupCandidatesForLine: async () => ({ orders: [], jobCards: [], jobEntries: [entry] }),
    listDispatchOrders: async () => [], findFmsEntries: async () => [entry],
    checkDispatchDuplicate: async () => ({ challanExists: true, invoiceExists: true }),
    listDispatchTransactions: async filter => transactions.filter(row => !filter.invoiceNo || row.invoiceNo === filter.invoiceNo),
    verifyDispatchPayloads: async (payloads, options) => {
      const verified = payloads.map(item => transactions.find(row => transactionMatchesPayload(row, item, options))).filter(Boolean);
      return { complete: verified.length === payloads.length, verified, missing: payloads.filter(item => !transactions.some(row => transactionMatchesPayload(row, item, options))) };
    },
    recordDispatchPayloads: async payloads => {
      writes++;
      assert.equal(payloads.length, 1);
      assert.equal(payloads[0].jobCardNo, 1610);
      assert.equal(payloads[0].itemName, '25 x 36/ 150');
      assert.equal(payloads[0].dispatchQty, '10000');
      transactions.push(...payloads.map(item => ({ ...item, id: 4000 })));
      return { status: 200 };
    },
  }, new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));
  const result = await postDispatchLine(db, String(selected._id), { actor: { type: 'user', userId: 'reviewer' }, expectedVersion: 1, manualPost: true });
  assert.equal(result.processingState, 'POSTED');
  assert.equal(result.flags.find(flag => flag.code === 'challan_reused_other_invoice').severity, 'visibility');
  assert.equal(writes, 1);
  assert.equal(transactions.length, 3);
  assert.equal(sibling.erpTransactionId, 3867);
  const repeated = await postDispatchLine(db, String(selected._id), { actor: { type: 'user', userId: 'reviewer' }, expectedVersion: result.version, manualPost: true });
  assert.ok(['POSTED', 'ALREADY_RECORDED'].includes(repeated.processingState));
  assert.equal(writes, 1, 'A second click must not create a second dispatch');
});

test('Dreamland buyer mapping survives fresh capacity checks and sends the ERP label without editing original Tally', async () => {
  const db = setup(), selected = db.state.dispatch_lines[0];
  db.state.dispatch_lines = [selected];
  Object.assign(selected, { voucherNumber: '1936/2026-27', voucherTypeName: 'GST SALE', voucherDate: '2026-09-23',
    challanNo: '1212', jobReference: '840', serialReference: '1818', quantity: 1476,
    partyName: 'DREAMLAND PUBLICATIONS, DELHI Board BooK', itemName: 'PRINTED BOOKS',
    description: 'LIL GIRL CREATE A FACE', reportOnly: true,
    overrides: { values: { orderId: 1817, serialReference: '1821', quantity: 1470 } } });
  const order = { id: 1817, jobCardNo: 840, jobCardId: 893, partyName: 'DREAMLAND PUBLICATIONS',
    itemName: 'LIL GIRL CREATE A FACE (MRP.300) PAD', orderQty: '4000', pendingQty: '1470' };
  const entry = { id: 13653, jobNo: 840, serialNumber: 1821, jobCardId: 893, partyName: order.partyName, itemName: order.itemName, qty: '4000' };
  const { postDispatchLine } = await applicationModule('src/lib/dispatch-processing.js', {
    ...services, getDispatchTransaction: async () => null,
    lookupCandidatesForLine: async () => ({ orders: [order], jobCards: [], jobEntries: [entry] }),
    listDispatchOrders: async () => [order],
    recordDispatchPayloads: async payloads => { assert.equal(payloads[0].partyName, order.partyName); writes++; return { status: 200 }; },
  }, new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));
  const result = await postDispatchLine(db, String(selected._id), { actor: { type: 'user', userId: 'reviewer' }, expectedVersion: 1, manualPost: true });
  assert.equal(result.processingState, 'POSTED');
  assert.equal(selected.partyName, 'DREAMLAND PUBLICATIONS, DELHI Board BooK');
  assert.equal(selected.quantity, 1476);
  assert.equal(writes, 1);
});

test('manual save rechecks legacy optional Sheet delivery notes instead of treating them as optional sales drafts', async () => {
  const db = setup(), selected = db.state.dispatch_lines[0];
  Object.assign(selected, { processingState: 'SOURCE_OPTIONAL', sourceKind: 'tally-sheet',
    voucherNumber: 'POPL/1431/26-27', voucherTypeName: 'Delivery Challan', voucherDate: '2026-11-24',
    challanNo: '110', jobReference: '900', itemName: 'KING QUEEN', quantity: 100, reportOnly: true });
  db.state.dispatch_documents[0].documentState = 'SOURCE_OPTIONAL';
  let lookups = 0;
  const { postDispatchLine } = await applicationModule('src/lib/dispatch-processing.js', {
    ...services, getDispatchTransaction: async () => null,
    lookupCandidatesForLine: async () => { lookups++; return { orders: [], jobCards: [], jobEntries: [] }; },
  }, new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));
  await assert.rejects(postDispatchLine(db, String(selected._id), { manualPost: true,
    actor: { type: 'user', userId: 'reviewer' }, expectedVersion: 1 }), error => {
    assert.equal(error.status, 409);
    assert.ok(error.issues.some(issue => /dispatch order/i.test(issue)), JSON.stringify(error.issues));
    return true;
  });
  assert.equal(lookups, 1);
  assert.equal(db.state.dispatch_documents[0].documentState, 'RECEIVED');
  assert.equal(selected.processingState, 'REVIEW_REQUIRED');
  assert.equal(writes, 0);
});

test('FMS submission rechecks the live allocation and cumulative balance before sending any physical write', async () => {
  for (const scenario of ['changed-allocation', 'excess-cumulative']) {
    const db = setup(), selected = db.state.dispatch_lines[0]; db.state.dispatch_lines = [selected];
    Object.assign(selected, { voucherNumber: '772/2026-27', voucherTypeName: 'GST SALE', voucherDate: '2026-11-24',
      challanNo: '110', jobReference: '900', serialReference: '101', itemName: 'KING QUEEN', description: 'KING QUEEN', quantity: 100 });
    const entry = { id: 1, jobNo: 900, serialNumber: 101, jobCardId: 100, itemName: 'KING QUEEN', partyName: 'School', qty: 1000 };
    const { postDispatchLine } = await applicationModule('src/lib/dispatch-processing.js', {
      ...services, getDispatchTransaction: async () => null,
      lookupCandidatesForLine: async () => ({ orders: [], jobCards: [], jobEntries: [entry] }),
      listDispatchOrders: async () => [],
      findFmsEntries: async () => [{ ...entry, qty: scenario === 'changed-allocation' ? 900 : 1000 }],
      listDispatchTransactions: async query => scenario === 'excess-cumulative' && query.jobCardNo ? [{ id: 44,
        jobCardId: 100, jobCardNo: 900, partyName: 'School', itemName: 'KING QUEEN', dispatchType: 'Delivery Note', dispatchQty: 950, effectiveQty: 950 }] : [],
      createDispatchOrder: async () => assert.fail('No order creation'),
    }, new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));
    const result = await postDispatchLine(db, String(selected._id), { actor: { type: 'user', userId: 'reviewer' }, expectedVersion: 1, manualPost: true });
    assert.equal(result.processingState, 'REVIEW_REQUIRED');
    assert.match(result.flags[0].reason, /allocation changed|projected 1050/);
    assert.equal(writes, 0);
    assert.equal(result.attemptId, null);
    assert.equal(db.state.dispatch_documents[0].writeLock, undefined);
  }
});

test('manual save reports why cancelled, rejected and uncertain entries cannot be resent', async () => {
  const { postDispatchLine } = await applicationModule('src/lib/dispatch-processing.js', services,
    new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));
  for (const state of ['SOURCE_OPTIONAL', 'SOURCE_CANCELLED', 'SOURCE_REMOVED', 'REJECTED', 'POSTING', 'VERIFICATION_REQUIRED', 'SOURCE_CHANGED_AFTER_POST']) {
    const db = setup(), selected = db.state.dispatch_lines[0];
    selected.processingState = state;
    await assert.rejects(postDispatchLine(db, String(selected._id), { manualPost: true,
      actor: { type: 'user', userId: 'reviewer' }, expectedVersion: 1 }), error => {
      assert.equal(error.status, 409);
      assert.ok(error.issues.length > 0, state);
      return true;
    });
    assert.equal(writes, 0, state);
  }
});

test('quantity corrections allow an omitted note, preserve original source, and revalidate the ERP payload', async () => {
  const db = setup(), selected = db.state.dispatch_lines[0];
  Object.assign(selected, { voucherNumber: '772/2026-27', voucherTypeName: 'GST SALE', voucherDate: '2026-11-24',
    challanNo: '110', jobReference: '900', itemName: 'KING QUEEN', quantity: 100, reportOnly: true });
  const { saveDispatchOverride } = await applicationModule('src/lib/dispatch-processing.js', {
    ...services, getDispatchTransaction: async () => null,
    lookupCandidatesForLine: async () => ({ orders: await services.listDispatchOrders({ jobCardNo: 900 }), jobCards: [], jobEntries: [] }),
  }, new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));
  for (const quantity of [0, -1, Infinity, '90']) {
    await assert.rejects(saveDispatchOverride(db, String(selected._id), { version: 1, values: { quantity }, note: 'Checked original document' }, { type: 'user', userId: 'reviewer' }), /greater than zero/);
  }
  const result = await saveDispatchOverride(db, String(selected._id), { version: 1, values: { quantity: 90 } }, { type: 'user', userId: 'reviewer' });
  assert.equal(result.processingState, 'READY_TO_POST');
  assert.equal(selected.quantity, 100);
  assert.equal(selected.overrides.values.quantity, 90);
  assert.equal(result.proposedPayloads[0].dispatchQty, '90');
  assert.equal(selected.overrideHistory[0].values.quantity, 90);
  assert.equal(selected.overrideHistory[0].note, '');
  assert.equal(writes, 0);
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
