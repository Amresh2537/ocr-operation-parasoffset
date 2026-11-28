import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { dispatchPostingStatus, dispatchSourceIssues } from '../src/lib/dispatch-posting-status.mjs';
import { dispatchWorkerHealth } from '../src/lib/dispatch-worker-health.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';

const source = () => ({ _id: new ObjectId(), companyKey: 'paras', voucherGuid: 'invoice', voucherNumber: 'INV/1', voucherDate: '2026-10-01',
  voucherTypeName: 'Sales', partyName: 'Buyer', itemName: 'Printed box', quantity: 100, unit: 'pcs', challanNo: '100',
  quantityRole: 'physical_item', sourcePresent: true, attemptId: null, version: 1, processingState: 'REVIEW_REQUIRED',
  reviewHold: { importId: 'source-review' }, detailedSalesImportId: 'source-review', flags: [] });

test('no-order lookup evidence does not replace the verified-item blocker with a false order prerequisite', () => {
  const status = dispatchPostingStatus({ ...source(), jobReference: '757', erpOrderEvidence: { jobReference: '757', orders: [] },
    flags: [{ code: 'missing_dispatch_order', severity: 'block', reason: 'Verify the FMS item; a dispatch order is not required.' }] });
  assert.match(status.reason, /a dispatch order is not required/);
  assert.doesNotMatch(status.reason, /No ERP dispatch order exists/);
});

test('accounting records name every missing physical field and explain the correction', () => {
  const row = { ...source(), quantityRole: 'accounting_only', quantity: null, unit: '', challanNo: '' };
  const status = dispatchPostingStatus(row);
  assert.equal(status.state, 'BLOCKED');
  for (const field of ['Product description', 'Physical quantity']) assert.ok(status.missingFields.includes(field));
  assert.match(status.action, /original invoice/);
  assert.doesNotMatch(status.reason, /approval/);
});

test('completed entries never show stale source-review or quantity blockers', () => {
  const row = { ...source(), processingState: 'POSTED', erpTransactionId: 3395, quantity: null, flags: [{ severity: 'block', code: 'qty_exceeds_pending' }] };
  assert.equal(dispatchPostingStatus(row).state, 'RECORDED');
  assert.deepEqual(dispatchPostingStatus(row).blockers, []);
  assert.match(dispatchPostingStatus(row).reason, /3395/);
});

test('charge quantities never become queued physical dispatches', () => {
  const status = dispatchPostingStatus({ ...source(), quantityRole: 'charge_only' });
  assert.equal(status.state, 'CONTEXT_ONLY');
  assert.deepEqual(status.missingFields, []);
});

test('source-specific reconciliation blockers retain their exact reason and correction', () => {
  const status = dispatchPostingStatus({ ...source(), flags: [{ code: 'detailed_source_2', severity: 'block',
    reason: 'Physical quantity/unit has not reconciled with a unique linked DN in the source.' }] });
  assert.equal(status.state, 'BLOCKED');
  assert.match(status.reason, /unique linked DN/);
  assert.doesNotMatch(status.reason, /approval/);
  assert.ok(status.blockers.some(blocker => blocker.code === 'detailed_source_2'));
});

test('quantity, duplicate, technical and existing-document conflicts have actionable reasons', () => {
  const status = dispatchPostingStatus({ ...source(), reviewHold: undefined,
    flags: [{ code: 'qty_exceeds_pending', severity: 'block', reason: 'Quantity 100 exceeds pending 0 on order 4.' }],
    existingDocumentCandidates: [{ id: 2991, jobCardNo: 1221, itemName: 'Printed box', dispatchQty: 100, challanNo: '10' }], jobReference: '1121' });
  assert.equal(status.blockers.length, 2);
  assert.match(status.reason, /1221/); assert.match(status.reason, /1121/);
  assert.match(status.blockers[1].action, /pending balance/);
  const uncertain = dispatchPostingStatus({ ...source(), processingState: 'VERIFICATION_REQUIRED', lastTechnicalError: 'ERP timeout' });
  assert.equal(uncertain.state, 'VERIFYING'); assert.match(uncertain.reason, /timeout/);
});

test('missing optional references do not prevent complete physical source authorization', () => {
  assert.deepEqual(dispatchSourceIssues(source()), []);
  assert.equal(dispatchSourceIssues({ ...source(), detailedJsonMapping: { evidence: { allocationRequired: true } } })[0].code, 'source_allocation_missing');
});

const policy = { enabled: true, sourceReviewAuthorized: true, companyKey: 'paras', generation: 'g1', enabledBy: 'admin' };
async function setup(rows) {
  const base = memorySaveDb({ dispatch_lines: rows, dispatch_documents: [{ companyKey: 'paras', voucherGuid: 'invoice', reviewHold: { importId: 'source-review' } }] });
  const db = { ...base, collection(name) { const collection = base.collection(name); return { ...collection, countDocuments: async filter => (await collection.find(filter).toArray()).length }; } };
  const service = await applicationModule('src/lib/dispatch-source-authorization.js', { appendDispatchAudit: async () => {} }, new Set(['src/lib/dispatch-audit.js']));
  return { db, ...service };
}

test('company authorization releases a complete source item, preserves missing siblings, and persists exact reasons', async () => {
  const clean = source(), missing = { ...source(), quantity: null };
  const other = { ...source(), companyKey: 'other' };
  const { db, releaseAuthorizedDispatchSources } = await setup([clean, missing, other]);
  const result = await releaseAuthorizedDispatchSources(db, policy);
  assert.equal(result.released, 1); assert.equal(result.blocked, 1);
  const rows = db.state.dispatch_lines;
  assert.equal(rows[0].reviewHold, undefined); assert.equal(rows[0].postingApproval.generation, 'g1');
  assert.ok(rows[1].reviewHold); assert.ok(rows[1].postingStatus.missingFields.includes('Physical quantity'));
  assert.ok(rows[2].reviewHold);
  assert.ok(db.state.dispatch_documents[0].reviewHold, 'An incomplete sibling retains the document review marker');
});

test('disabled/revoked policy and attempted rows cannot release source review', async () => {
  const attempted = { ...source(), attemptId: 'old-write' };
  const { db, releaseAuthorizedDispatchSources } = await setup([source(), attempted]);
  for (const p of [{ ...policy, enabled: false }, { ...policy, sourceReviewAuthorized: false }]) {
    assert.equal((await releaseAuthorizedDispatchSources(db, p)).released, 0);
  }
  assert.equal((await releaseAuthorizedDispatchSources(db, policy)).released, 1);
  assert.ok(db.state.dispatch_lines[1].reviewHold);
});

test('legacy manual approval metadata does not gate complete original-document fields', async () => {
  const manual = { ...source(), reviewHold: { importId: 'reco', manualApprovalRequired: true, reason: 'Review October changes.' } };
  const { db, releaseAuthorizedDispatchSources } = await setup([manual]);
  const result = await releaseAuthorizedDispatchSources(db, policy);
  assert.equal(result.released, 1);
  assert.equal(result.blocked, 0);
  assert.equal(db.state.dispatch_lines[0].reviewHold, undefined);
});

test('explicit period approval releases complete manual imports but retains conflicting source values', async () => {
  const manual = { ...source(), reviewHold: { importId: 'reco', manualApprovalRequired: true } };
  const conflict = { ...source(), reviewHold: manual.reviewHold, tallyRecoEvidence: { conflicts: [{ field: 'poNumber', existing: 'PO/1', incoming: 'PO/2' }] } };
  const { db, releaseAuthorizedDispatchSources } = await setup([manual, conflict]);
  const result = await releaseAuthorizedDispatchSources(db, { ...policy, manualReviewApprovedPeriod: { from: '2026-10-01', to: '2026-11-18' } });
  assert.equal(result.released, 1);
  assert.equal(result.blocked, 1);
  assert.ok(db.state.dispatch_lines[1].reviewHold);
});

test('new JSON conflicts and ambiguous references remain held under automatic source approval', async () => {
  const conflict = { ...source(), tallyJsonEvidence: { conflicts: [{ field: 'amount', existing: 10, incoming: 20 }] } };
  const ambiguous = { ...source(), tallyJsonEvidence: { references: { allocationRequired: true, jobNumbers: ['29', '30'] } } };
  const { db, releaseAuthorizedDispatchSources } = await setup([conflict, ambiguous]);
  const result = await releaseAuthorizedDispatchSources(db, policy);
  assert.equal(result.released, 0);
  assert.equal(result.blocked, 2);
  assert.ok(db.state.dispatch_lines.every(row => row.reviewHold));
});

test('worker health distinguishes an enabled setting from a running background process', () => {
  const now = Date.now();
  assert.equal(dispatchWorkerHealth(null, 'paras', now).active, false);
  assert.equal(dispatchWorkerHealth({ companyKey: 'other', heartbeatAt: new Date(now) }, 'paras', now).active, false);
  assert.equal(dispatchWorkerHealth({ companyKey: 'paras', status: 'PROCESSING', heartbeatAt: new Date(now - 1000) }, 'paras', now).active, true);
  assert.equal(dispatchWorkerHealth({ companyKey: 'paras', status: 'PROCESSING', heartbeatAt: new Date(now - 600000) }, 'paras', now).status, 'OFFLINE');
});
