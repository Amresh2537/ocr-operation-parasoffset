import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { buildDispatchAmendment, amendmentSourceSnapshot } from '../src/lib/dispatch-amendment.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { saveStandingInstruction } from '../src/lib/dispatch-standing-instructions.mjs';

let transactions, patches, failPatch, failRead, enabled, audits, pendingQty, lookup;
const services = {
  dispatchWritesEnabled: () => enabled,
  getDispatchTransactionById: async id => { if (failRead) throw Error('ERP unavailable'); return structuredClone(transactions.find(row => String(row.id) === String(id)) || null); },
  listDispatchTransactions: async () => { if (failRead) throw Error('ERP unavailable'); return structuredClone(transactions); },
  listDispatchOrders: async () => [{ id: 9, jobCardNo: 90, itemName: 'Book', partyName: 'Client', orderQty: '200', pendingQty }],
  lookupCandidatesForLine: async () => lookup,
  checkDispatchDuplicate: async () => ({ invoiceExists: false, dnExists: false }),
  patchDispatchTransaction: async (id, patch) => { patches.push({ id, patch }); if (failPatch) throw Error('Timeout'); Object.assign(transactions.find(row => row.id === id), patch); },
  appendDispatchAudit: async (_db, _line, audit) => { audits.push(audit); },
};
const app = await applicationModule('src/lib/dispatch-amendment-service.js', services, new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));
const actor = { type: 'user', userId: 'reviewer-1' };
function setup() {
  transactions = [{ id: 44, challanNo: 'CH1', invoiceNo: 'INV1', itemName: 'Book', jobCardNo: 90, dispatchDate: '2026-11-01', dispatchQty: '100', effectiveQty: '100', rate: '2', jobValue: '200', dispatchType: 'Invoice' }];
  patches = []; audits = []; failPatch = false; failRead = false; enabled = true; pendingQty = '100';
  lookup = { orders: [], jobEntries: [] };
  const original = { voucherNumber: 'INV1', voucherTypeName: 'Sales', partyName: 'Client', itemName: 'Book', quantity: 100, rate: 2, voucherDate: '2026-11-01', challanNo: 'CH1', jobReference: '90' };
  const line = { ...original, _id: new ObjectId(), quantity: 120, sourcePresent: true, companyKey: 'paras', voucherGuid: 'guid1', version: 3, sourceFingerprint: 'fresh',
    processingState: 'SOURCE_CHANGED_AFTER_POST', reportOnly: false, syncMode: 'LIVE', erpTransactionId: 44, sourceBeforeChange: amendmentSourceSnapshot(original), erpTransactions: transactions };
  return memorySaveDb({ dispatch_lines: [line], dispatch_documents: [{ companyKey: 'paras', voucherGuid: 'guid1' }] });
}
async function approval(db) {
  const line = db.state.dispatch_lines[0];
  const preview = await app.previewDispatchAmendment(db, String(line._id));
  return { version: line.version, token: preview.token, approved: true, note: 'Quantity corrected against revised voucher.' };
}

function matchedLegacy() {
  const db = setup(), line = db.state.dispatch_lines[0];
  line.quantity = 100; line.amount = 200; line.sourceBeforeChange = null;
  transactions[0].partyName = 'Client';
  return db;
}
test('a legacy changed-source entry becomes green only after a fresh exact ERP match without writes', async () => {
  const db = matchedLegacy(), line = db.state.dispatch_lines[0];
  enabled = false; line.reportOnly = true;
  const saved = await app.recheckDispatchAmendment(db, String(line._id), { version: line.version }, actor);
  assert.equal(saved.processingState, 'ALREADY_RECORDED');
  assert.equal(saved.existingDispatch.id, 44);
  assert.equal(saved.amendment.status, 'RECONCILED');
  assert.deepEqual(saved.writePayloads, transactions);
  assert.deepEqual(saved.proposedPayloads, transactions);
  assert.equal(patches.length, 0);
  assert.equal(audits.at(-1).resolved, true);
});

function missingLegacyLink() {
  const db = matchedLegacy(), line = db.state.dispatch_lines[0];
  delete line.erpTransactionId;
  delete line.erpTransactions;
  return db;
}

test('recheck restores a missing legacy ERP link only after a fresh exact match', async () => {
  const db = missingLegacyLink(), line = db.state.dispatch_lines[0];
  enabled = false;
  const saved = await app.recheckDispatchAmendment(db, String(line._id), { version: line.version }, actor);
  assert.equal(saved.processingState, 'ALREADY_RECORDED');
  assert.equal(saved.erpTransactionId, 44);
  assert.deepEqual(saved.erpTransactions, transactions);
  assert.equal(audits.at(-1).transactionId, 44);
  assert.equal(patches.length, 0);
});

test('recheck verifies the single transaction recognized through a fresh ERP order mapping', async () => {
  const db = missingLegacyLink(), line = db.state.dispatch_lines[0];
  line.itemName = 'MONO BOX';
  line.description = 'BOTANICA 3D SERUM 30 ML SALE\nCTN (3P23040158)';
  transactions[0].itemName = 'BOTANICA 3D SERUM 30ML SALE CTN (3P23040158)';
  lookup.orders = [{ id: 9, jobCardNo: 90, itemName: transactions[0].itemName,
    partyName: 'Client', orderQty: '200', pendingQty: '100' }];
  const saved = await app.recheckDispatchAmendment(db, String(line._id), { version: line.version }, actor);
  assert.equal(saved.processingState, 'ALREADY_RECORDED');
  assert.equal(saved.erpTransactionId, 44);
  assert.equal(patches.length, 0);
});

test('a missing ERP link cannot be inferred from ambiguous, invalid or mismatching transactions', async () => {
  for (const mutate of [
    () => { transactions.push({ ...transactions[0], id: 45 }); },
    () => { transactions.length = 0; },
    () => { transactions[0].id = null; },
    () => { transactions[0].jobCardNo = 91; },
    () => { transactions[0].partyName = 'Other buyer'; },
    () => { transactions[0].dispatchQty = '99'; },
    () => { transactions[0].dispatchDate = '2026-11-02'; },
    () => { transactions[0].jobValue = '199'; },
    () => { transactions[0].poNo = 'OTHER-PO'; },
    db => { db.state.dispatch_lines.push({ ...db.state.dispatch_lines[0], _id: new ObjectId() }); },
    () => { failRead = true; },
  ]) {
    const db = missingLegacyLink(), line = db.state.dispatch_lines[0]; mutate(db);
    await assert.rejects(app.recheckDispatchAmendment(db, String(line._id), { version: line.version }, actor));
    assert.equal(db.state.dispatch_lines[0].processingState, 'SOURCE_CHANGED_AFTER_POST');
    assert.equal(db.state.dispatch_lines[0].erpTransactionId, undefined);
    assert.equal(audits.length, 0);
    assert.equal(patches.length, 0);
    assert.equal(db.state.dispatch_documents[0].writeLock, undefined);
  }
});

test('recheck refuses conflicting saved ERP links instead of replacing them', async () => {
  const db = matchedLegacy(), line = db.state.dispatch_lines[0];
  line.erpTransactions = [{ id: 45 }];
  await assert.rejects(app.recheckDispatchAmendment(db, String(line._id), { version: line.version }, actor), /single existing ERP transaction/);
  assert.equal(line.erpTransactionId, 44);
  assert.equal(patches.length, 0);
});

test('recheck compares Tally per-unit rates only with the same explicit source unit', async () => {
  for (const [rate, unit, accepted] of [['2.00/Nos', 'Nos', true], ['2.00/100 Nos', 'Nos', false], ['2.00/Box', 'Nos', false], ['2.00/Nos', '', false]]) {
    const db = missingLegacyLink(), line = db.state.dispatch_lines[0];
    Object.assign(line, { rate, unit });
    const recheck = () => app.recheckDispatchAmendment(db, String(line._id), { version: line.version }, actor);
    if (accepted) assert.equal((await recheck()).erpTransactionId, 44);
    else await assert.rejects(recheck());
    assert.equal(patches.length, 0);
  }
});

test('recheck reports the actual PO values without restoring a mismatching legacy link', async () => {
  const db = missingLegacyLink(), line = db.state.dispatch_lines[0];
  line.poNumber = 'JOB NO 2052'; transactions[0].poNo = '09/03/2026';
  await assert.rejects(app.recheckDispatchAmendment(db, String(line._id), { version: line.version }, actor),
    /Tally: JOB NO 2052; ERP: 09\/03\/2026/);
  assert.equal(db.state.dispatch_lines[0].erpTransactionId, undefined);
  assert.equal(patches.length, 0);
});
test('legacy ERP recheck retains holds for identity, quantity, date, billing or uncertain update differences', async () => {
  for (const mutate of [
    () => { transactions[0].jobCardNo = 91; },
    () => { transactions[0].partyName = 'Other buyer'; },
    () => { transactions[0].dispatchQty = '99'; },
    () => { transactions[0].effectiveQty = '0'; },
    () => { transactions[0].dispatchDate = '2026-11-02'; },
    () => { transactions[0].jobValue = '199'; },
    () => { transactions[0].rate = '3'; },
    () => { transactions[0].poNo = 'OLD-PO'; },
    db => { const line = db.state.dispatch_lines[0]; line.amount = 201; line.invoiceBilling = { jobValue: '200' }; },
    db => { db.state.dispatch_lines[0].jobReference = ''; },
    db => { db.state.dispatch_documents[0].isCancelled = true; },
    db => { db.state.dispatch_lines[0].amendment = { status: 'VERIFICATION_REQUIRED' }; },
    () => { failRead = true; },
  ]) {
    const db = matchedLegacy(), line = db.state.dispatch_lines[0]; mutate(db);
    await assert.rejects(app.recheckDispatchAmendment(db, String(line._id), { version: line.version }, actor));
    assert.equal(db.state.dispatch_lines[0].processingState, 'SOURCE_CHANGED_AFTER_POST');
    assert.equal(patches.length, 0);
  }
});

test('recheck calculates current invoice charges and refreshes cached billing and payload evidence', async () => {
  const db = matchedLegacy(), line = db.state.dispatch_lines[0];
  line.invoiceBilling = { jobValue: '200', includedChargeIds: [] };
  line.writePayloads = [{ ...transactions[0], jobValue: '200' }];
  const charge = { ...line, _id: new ObjectId(), itemName: 'Cartons', quantityRole: 'charge_only', amount: 5, quantity: 1 };
  delete charge.invoiceBilling;
  db.state.dispatch_lines.push(charge);
  transactions[0].jobValue = '205';
  const saved = await app.recheckDispatchAmendment(db, String(line._id), { version: line.version }, actor);
  assert.equal(saved.processingState, 'ALREADY_RECORDED');
  assert.equal(saved.invoiceBilling.jobValue, '205.00');
  assert.deepEqual(saved.invoiceBilling.includedChargeIds, [String(charge._id)]);
  assert.equal(saved.writePayloads[0].jobValue, '205');
  assert.equal(patches.length, 0);
});

test('a standing instruction saved after amendment preview is enforced before PATCH', async () => {
  const db = setup(), line = db.state.dispatch_lines[0];
  const approved = await approval(db);
  await saveStandingInstruction(db, { companyKey: 'paras', ruleId: 'require-po', version: 0, active: true, mode: 'enforced',
    instruction: 'Require a PO before updating Client dispatches.', conditions: [],
    actions: [{ kind: 'require_fields', target: 'source', fields: ['poNumber'], message: 'PO required before updating ERP.' }],
    note: 'User standing instruction' }, actor);
  await assert.rejects(app.approveDispatchAmendment(db, String(line._id), approved, actor), /PO required before updating ERP/);
  assert.equal(patches.length, 0);
  assert.equal(line.amendment, undefined);
});

test('a new field omission cannot silently change an already approved amendment', async () => {
  const db = setup(), line = db.state.dispatch_lines[0];
  const approved = await approval(db);
  await saveStandingInstruction(db, { companyKey: 'paras', ruleId: 'omit-value', version: 0, active: true, mode: 'enforced',
    instruction: 'Withhold job value from this update.', conditions: [], actions: [{ kind: 'omit_fields', fields: ['jobValue'] }],
    note: 'User standing instruction' }, actor);
  await assert.rejects(app.approveDispatchAmendment(db, String(line._id), approved, actor), /withhold jobValue/);
  assert.equal(patches.length, 0);
});
test('approval patches the existing primary key and saves reviewer, before/after and verified result', async () => {
  const db = setup(), line = db.state.dispatch_lines[0];
  const result = await app.approveDispatchAmendment(db, String(line._id), await approval(db), actor);
  assert.equal(patches.length, 1);
  assert.deepEqual(patches[0], { id: 44, patch: { dispatchQty: '120', effectiveQty: '120', jobValue: '240' } });
  assert.equal(result.processingState, 'POSTED');
  assert.equal(result.amendment.approvedBy.userId, actor.userId);
  assert.equal(result.amendment.baseline.dispatchQty, '100');
  assert.equal(result.sourceBeforeChange, null);
  assert.equal(audits[0].outcome, 'AMENDMENT_APPROVED');
  assert.equal(db.state.dispatch_documents[0].writeLock, undefined);
});
test('changed ERP data invalidates an approval preview without writing', async () => {
  const db = setup(), input = await approval(db);
  transactions[0].rate = '3';
  await assert.rejects(app.approveDispatchAmendment(db, String(db.state.dispatch_lines[0]._id), input, actor), /changed since/);
  assert.equal(patches.length, 0);
});
test('reject preserves the existing ERP record and records the decision', async () => {
  const db = setup(), line = db.state.dispatch_lines[0];
  const result = await app.rejectDispatchAmendment(db, String(line._id), { version: 3, note: 'Keep original' }, actor);
  assert.equal(result.processingState, 'REJECTED');
  assert.equal(transactions[0].dispatchQty, '100');
  assert.equal(patches.length, 0);
});
test('uncertain PATCH blocks a second approval and verification never resends', async () => {
  const db = setup(), id = String(db.state.dispatch_lines[0]._id);
  failPatch = true;
  let result = await app.approveDispatchAmendment(db, id, await approval(db), actor);
  assert.equal(result.amendment.status, 'VERIFICATION_REQUIRED');
  const retry = await approval(db);
  await assert.rejects(app.approveDispatchAmendment(db, id, retry, actor), /Verify the earlier/);
  await assert.rejects(app.rejectDispatchAmendment(db, id, { version: result.version, note: 'Reject' }, actor), /Verify the earlier/);
  result = await app.verifyDispatchAmendment(db, id, { version: result.version }, actor);
  assert.equal(result.amendment.status, 'VERIFICATION_REQUIRED');
  assert.equal(patches.length, 1);
  Object.assign(transactions[0], result.amendment.patch);
  result = await app.verifyDispatchAmendment(db, id, { version: result.version }, actor);
  assert.equal(result.processingState, 'POSTED');
  assert.equal(patches.length, 1);
});
test('stale source versions and concurrent voucher writes prevent an update', async () => {
  const db = setup(), input = await approval(db), line = db.state.dispatch_lines[0];
  await assert.rejects(app.approveDispatchAmendment(db, String(line._id), { ...input, version: 2 }, actor), /changed/);
  db.state.dispatch_documents[0].writeLock = { attemptId: 'other', expiresAt: new Date(Date.now() + 60000) };
  await assert.rejects(app.approveDispatchAmendment(db, String(line._id), input, actor), /synced or updated/);
  assert.equal(patches.length, 0);
});
test('unsupported identity changes and ambiguous allocations cannot be approved', () => {
  const db = setup(), line = db.state.dispatch_lines[0];
  line.itemName = 'Another book';
  assert.equal(buildDispatchAmendment(line, transactions).canApprove, false);
  line.itemName = 'Book'; line.erpTransactions.push({ id: 45 });
  assert.equal(buildDispatchAmendment(line, transactions).canApprove, false);
});
test('invoice-only quantity updates keep effective quantity zero', () => {
  const db = setup(); transactions[0].dispatchType = 'Only for Invoice';
  assert.equal(buildDispatchAmendment(db.state.dispatch_lines[0], transactions).patch.effectiveQty, '0');
});
test('report-only and disabled server switches cannot be bypassed by approval', async () => {
  const db = setup(), input = await approval(db), line = db.state.dispatch_lines[0];
  line.reportOnly = true;
  await assert.rejects(app.approveDispatchAmendment(db, String(line._id), input, actor), /Report-only/);
  enabled = false;
  await assert.rejects(app.approveDispatchAmendment(db, String(line._id), input, actor), /disabled/);
  assert.equal(patches.length, 0);
});

test('an unsigned decision cannot send a PATCH', async () => {
  const db = setup(), input = await approval(db), id = String(db.state.dispatch_lines[0]._id);
  await assert.rejects(app.approveDispatchAmendment(db, id, { ...input, approved: false }, actor), /Explicit approval/);
  await assert.rejects(app.approveDispatchAmendment(db, id, input, {}), /Sign in/);
  assert.equal(patches.length, 0);
});

test('verification of a prior update cannot approve a newer source revision', async () => {
  const db = setup(), id = String(db.state.dispatch_lines[0]._id);
  failPatch = true;
  const prior = await app.approveDispatchAmendment(db, id, await approval(db), actor);
  Object.assign(transactions[0], prior.amendment.patch);
  Object.assign(db.state.dispatch_lines[0], { sourceFingerprint: 'newer', quantity: 140, version: prior.version + 1 });
  const result = await app.verifyDispatchAmendment(db, id, { version: prior.version + 1 }, actor);
  assert.equal(result.processingState, 'SOURCE_CHANGED_AFTER_POST');
  assert.equal(result.sourceBeforeChange.quantity, 120);
  assert.equal(result.amendment.status, 'VERIFIED');
  const next = await app.previewDispatchAmendment(db, id);
  assert.equal(next.canApprove, true);
  assert.equal(next.patch.dispatchQty, '140');
  assert.equal(patches.length, 1);
});

test('legacy rows with no old source cannot approve inferred changes', () => {
  const db = setup(); db.state.dispatch_lines[0].sourceBeforeChange = null;
  assert.equal(buildDispatchAmendment(db.state.dispatch_lines[0], transactions).canApprove, false);
});

test('quantity increases cannot exceed fresh ERP pending quantity', async () => {
  const db = setup(), id = String(db.state.dispatch_lines[0]._id);
  pendingQty = '10';
  const preview = await app.previewDispatchAmendment(db, id);
  assert.equal(preview.canApprove, false);
  assert.match(preview.reasons.join(' '), /exceeds.*remaining quantity/);
  await assert.rejects(app.approveDispatchAmendment(db, id, await approval(db), actor), /exceeds.*remaining quantity/);
  assert.equal(patches.length, 0);
});

test('another dispatch consuming capacity invalidates a previously reviewed approval', async () => {
  const db = setup(), input = await approval(db);
  pendingQty = '5';
  await assert.rejects(app.approveDispatchAmendment(db, String(db.state.dispatch_lines[0]._id), input, actor), /changed since/);
  assert.equal(patches.length, 0);
});

test('quantity corrections preserve an existing effective-quantity override by blocking automatic replacement', () => {
  const db = setup(); transactions[0].effectiveQty = '80';
  const preview = buildDispatchAmendment(db.state.dispatch_lines[0], transactions);
  assert.equal(preview.canApprove, false);
  assert.match(preview.reasons.join(' '), /existing override/);
});

test('job values use decimal multiplication without floating-point residue', () => {
  const db = setup(), line = db.state.dispatch_lines[0];
  Object.assign(line.sourceBeforeChange, { quantity: '0.1', rate: '0.1' });
  Object.assign(line, { quantity: '0.2', rate: '0.1' });
  Object.assign(transactions[0], { dispatchQty: '0.1', effectiveQty: '0.1', rate: '0.1' });
  assert.equal(buildDispatchAmendment(line, transactions).patch.jobValue, '0.02');
});

test('nonbillable records cannot be given a nonzero rate through amendment approval', () => {
  const db = setup(); transactions[0].isBillable = false;
  db.state.dispatch_lines[0].rate = '3';
  const preview = buildDispatchAmendment(db.state.dispatch_lines[0], transactions);
  assert.equal(preview.canApprove, false);
  assert.match(preview.reasons.join(' '), /nonbillable/);
});

test('cancelled source documents cannot update ERP even with a previously obtained approval token', async () => {
  const db = setup(), input = await approval(db);
  db.state.dispatch_documents[0].documentState = 'SOURCE_CANCELLED';
  await assert.rejects(app.approveDispatchAmendment(db, String(db.state.dispatch_lines[0]._id), input, actor), /cancelled/);
  assert.equal(patches.length, 0);
  assert.equal(db.state.dispatch_documents[0].writeLock, undefined);
});

test('an uncertain update remains verifiable after its source is removed without reviving that source', async () => {
  const db = setup(), id = String(db.state.dispatch_lines[0]._id);
  failPatch = true;
  const prior = await app.approveDispatchAmendment(db, id, await approval(db), actor);
  Object.assign(transactions[0], prior.amendment.patch);
  Object.assign(db.state.dispatch_lines[0], { sourcePresent: false, processingState: 'SOURCE_REMOVED', version: prior.version + 1 });
  const result = await app.verifyDispatchAmendment(db, id, { version: prior.version + 1 }, actor);
  assert.equal(result.amendment.status, 'VERIFIED');
  assert.equal(result.processingState, 'SOURCE_REMOVED');
  assert.equal(result.sourcePresent, false);
  assert.equal(patches.length, 1);
});

function linkedInvoiceSetup(dnQuantity) {
  const db = setup(), line = db.state.dispatch_lines[0];
  Object.assign(transactions[0], { dispatchType: 'Only for Invoice', effectiveQty: '0', linkedDnNos: 'DN-CH', partyName: 'Client' });
  line.erpTransactions = [{ ...transactions[0] }];
  line.linkedDnNos = 'DN-CH'; line.sourceBeforeChange.linkedDnNos = 'DN-CH';
  const dn = { id: 55, challanNo: 'DN-CH', dnNo: 'DN1', invoiceNo: '', dispatchType: 'Delivery Note', dispatchDate: '2026-11-01', dispatchQty: String(dnQuantity), effectiveQty: String(dnQuantity), jobCardNo: 90, itemName: 'Book', partyName: 'Client' };
  transactions.push(dn);
  db.state.dispatch_documents.push({ companyKey: 'paras', voucherGuid: 'dn-guid', voucherNumber: 'DN1', challanNo: 'DN-CH', voucherTypeName: 'Delivery Challan', documentState: 'RECEIVED' });
  db.state.dispatch_lines.push({ _id: new ObjectId(), companyKey: 'paras', voucherGuid: 'dn-guid', sourcePresent: true, processingState: 'POSTED', proposedPayloads: [dn] });
  return db;
}

test('invoice-only quantity amendment is blocked when the verified delivery allocation does not cover it', async () => {
  const db = linkedInvoiceSetup(100), id = String(db.state.dispatch_lines[0]._id);
  const preview = await app.previewDispatchAmendment(db, id);
  assert.equal(preview.canApprove, false);
  assert.match(preview.reasons.join(' '), /linked DN item quantity/);
  await assert.rejects(app.approveDispatchAmendment(db, id, await approval(db), actor), /linked DN item quantity/);
  assert.equal(patches.length, 0);
});

test('invoice-only amendment accepts an exact fresh DN allocation referenced by ERP challan number', async () => {
  const db = linkedInvoiceSetup(120), id = String(db.state.dispatch_lines[0]._id);
  const preview = await app.previewDispatchAmendment(db, id);
  assert.equal(preview.canApprove, true, preview.reasons.join(' '));
  const result = await app.approveDispatchAmendment(db, id, await approval(db), actor);
  assert.equal(result.processingState, 'POSTED');
  assert.equal(patches.length, 1);
  assert.equal(patches[0].patch.effectiveQty, '0');
  assert.equal(transactions[1].dispatchQty, '120', 'the physical delivery itself must not be changed');
});

test('adding delivery references cannot silently change a physical invoice into an invoice-only transaction', () => {
  const db = setup(); db.state.dispatch_lines[0].linkedDnNos = 'DN1';
  const preview = buildDispatchAmendment(db.state.dispatch_lines[0], transactions);
  assert.equal(preview.canApprove, false);
  assert.match(preview.reasons.join(' '), /dispatch type/);
});

test('automatic reconciliation holds quantity changes for review without writing', async () => {
  const db = setup();
  db.state.dispatch_settings = [{ _id: 'received-automation', enabled: true, companyKey: 'paras', generation: 'g1' }];
  const totals = await app.reconcileAutomaticDispatchAmendments(db, { enabled: true, companyKey: 'paras', enabledBy: 'admin', generation: 'g1' });
  assert.deepEqual(totals, { updated: 0, held: 1, verifying: 0 });
  assert.equal(patches.length, 0);
  assert.equal(db.state.dispatch_lines[0].processingState, 'SOURCE_CHANGED_AFTER_POST');
  assert.match(db.state.dispatch_lines[0].amendmentBlockers.join(' '), /require review/);
});

test('challan identity edits cannot be mixed with quantity changes or create a replacement dispatch', async () => {
  const db = setup();
  db.state.dispatch_lines[0].challanNo = 'CH2';
  const totals = await app.reconcileAutomaticDispatchAmendments(db, { enabled: true, companyKey: 'paras', enabledBy: 'admin' });
  assert.equal(totals.held, 1);
  assert.equal(patches.length, 0);
  assert.match(db.state.dispatch_lines[0].amendmentBlockers.join(' '), /challan identity correction separately/);
});

test('a standalone challan correction verifies the same primary key after the old challan stops matching', async () => {
  const db = setup(), line = db.state.dispatch_lines[0];
  line.quantity = 100; line.challanNo = 'CH2';
  const result = await app.approveDispatchAmendment(db, String(line._id), await approval(db), actor);
  assert.deepEqual(patches, [{ id: 44, patch: { challanNo: 'CH2' } }]);
  assert.equal(result.processingState, 'POSTED');
  assert.equal(result.erpTransactionId, 44);
  assert.equal(transactions[0].effectiveQty, '100');
});

test('an existing isAdhoc flag cannot bypass cumulative order limits during a source amendment', async () => {
  const db = setup();
  db.state.dispatch_lines[0].quantity = 350;
  transactions[0].isAdhoc = true;
  const input = await approval(db);
  await assert.rejects(app.approveDispatchAmendment(db, String(db.state.dispatch_lines[0]._id), input, actor), /ordered 200, dispatched 100, requested 250.*allowed 200/);
  assert.equal(patches.length, 0);
  assert.equal(db.state.dispatch_order_locks.length, 0);
});

function poCorrection({ snapshot = false, link = true } = {}) {
  const db = matchedLegacy(), line = db.state.dispatch_lines[0];
  transactions[0].poNo = '09/03/2026';
  line.poNumber = 'JOB NO 2052';
  if (snapshot) line.sourceBeforeChange = amendmentSourceSnapshot({ ...line, poNumber: '09/03/2026' });
  if (!link) { delete line.erpTransactionId; delete line.erpTransactions; }
  db.state.dispatch_settings = [{ _id: 'received-automation', enabled: true, companyKey: 'paras', generation: 'g1' }];
  return db;
}
const poPolicy = { enabled: true, companyKey: 'paras', enabledBy: 'admin', generation: 'g1' };

test('PO-only corrections preserve quantity and billing on the same primary key, including legacy records', async () => {
  for (const options of [{ snapshot: true }, {}, { link: false }]) {
    const db = poCorrection(options), before = structuredClone(transactions[0]);
    const totals = await app.reconcileAutomaticDispatchAmendments(db, poPolicy);
    assert.deepEqual(totals, { updated: 1, held: 0, verifying: 0 }, db.state.dispatch_lines[0].amendmentBlockers?.join(' '));
    assert.deepEqual(patches, [{ id: 44, patch: { poNo: 'JOB NO 2052' } }]);
    assert.deepEqual(transactions, [{ ...before, poNo: 'JOB NO 2052' }]);
    assert.equal(db.state.dispatch_lines[0].processingState, 'POSTED');
    assert.equal(db.state.dispatch_lines[0].erpTransactionId, 44);
    assert.equal(db.state.dispatch_lines[0].amendment.baseline.poNo, '09/03/2026');
    assert.equal(db.state.dispatch_lines[0].amendment.status, 'VERIFIED');
    assert.deepEqual(await app.reconcileAutomaticDispatchAmendments(db, poPolicy), { updated: 0, held: 0, verifying: 0 });
    assert.equal(patches.length, 1);
  }
});

test('a PO correction cannot hide quantity, billing, identity, date or allocation changes', async () => {
  for (const mutate of [
    db => { db.state.dispatch_lines[0].quantity = 101; },
    db => { db.state.dispatch_lines[0].amount = 201; },
    db => { db.state.dispatch_lines[0].rate = 3; },
    db => { db.state.dispatch_lines[0].voucherDate = '2026-11-02'; },
    db => { db.state.dispatch_lines[0].partyName = 'Other buyer'; },
    db => { db.state.dispatch_lines[0].jobReference = '91'; },
    db => { db.state.dispatch_lines[0].linkedDnNos = 'DN2'; },
    db => { db.state.dispatch_lines[0].poNumber = ''; },
    db => { db.state.dispatch_lines[0].poNumber = 'x'.repeat(301); },
    () => { transactions[0].effectiveQty = '80'; },
    () => { transactions[0].jobValue = '199'; },
    db => { const line = db.state.dispatch_lines[0]; db.state.dispatch_lines.push({ ...line, _id: new ObjectId(), quantityRole: 'charge_only', amount: 5, quantity: 1 }); },
    db => { db.state.dispatch_lines[0].erpTransactions = [{ id: 45 }]; },
    db => { db.state.dispatch_documents[0].isCancelled = true; },
  ]) {
    const db = poCorrection(); mutate(db);
    const totals = await app.reconcileAutomaticDispatchAmendments(db, poPolicy);
    assert.ok(totals.held >= 1);
    assert.equal(patches.length, 0);
    assert.equal(db.state.dispatch_lines[0].processingState, 'SOURCE_CHANGED_AFTER_POST');
  }
});

test('PO preview validates explicit per-unit rates and refreshes ERP before writing', async () => {
  const db = poCorrection(), line = db.state.dispatch_lines[0];
  Object.assign(line, { rate: '2.00/Nos', unit: 'Nos' });
  const preview = await app.previewDispatchAmendment(db, String(line._id));
  assert.equal(preview.canApprove, true, preview.reasons.join(' '));
  transactions[0].jobValue = '199';
  await assert.rejects(app.approveDispatchAmendment(db, String(line._id), { version: line.version, token: preview.token, approved: true, note: 'PO correction' }, actor), /changed since/);
  assert.equal(patches.length, 0);
});

test('an uncertain PO PATCH is verified without resending or posting quantity again', async () => {
  const db = poCorrection(); failPatch = true;
  assert.deepEqual(await app.reconcileAutomaticDispatchAmendments(db, poPolicy), { updated: 0, held: 0, verifying: 1 });
  assert.deepEqual(await app.reconcileAutomaticDispatchAmendments(db, poPolicy), { updated: 0, held: 0, verifying: 1 });
  assert.equal(patches.length, 1);
  transactions[0].poNo = 'JOB NO 2052';
  assert.deepEqual(await app.reconcileAutomaticDispatchAmendments(db, poPolicy), { updated: 1, held: 0, verifying: 0 });
  assert.equal(patches.length, 1);
  assert.equal(transactions[0].dispatchQty, '100');
  assert.equal(transactions[0].jobValue, '200');
});


test('a PO already corrected externally still requires quantity and billing validation', async () => {
  const db = poCorrection({ snapshot: true }), line = db.state.dispatch_lines[0];
  transactions[0].poNo = line.poNumber;
  transactions[0].dispatchQty = '99';
  const preview = await app.previewDispatchAmendment(db, String(line._id));
  assert.equal(preview.canApprove, false);
  assert.match(preview.reasons.join(' '), /match|quantity/);
  const totals = await app.reconcileAutomaticDispatchAmendments(db, poPolicy);
  assert.equal(totals.held, 1);
  assert.equal(patches.length, 0);
});
