import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { effectiveDispatchSource } from '../bridge/dispatch-references.mjs';
import { dispatchBuyerConfirmationOption } from '../src/lib/dispatch-buyer-confirmation.mjs';
import { postingPartyMatches } from '../src/lib/dispatch-posting-rules.mjs';

const actor = { type: 'user', userId: 'reviewer' };
const buyer = 'Pacxgen International (U.P)';
const request = { orderId: 1506, partyName: 'PACXGEN INTERNATIONAL' };
async function harness({ manualError, manualVerified = true, balanceUpdated = true } = {}) {
  const row = { _id: new ObjectId(), companyKey: 'paras', voucherGuid: 'invoice-2668', lineIdentity: 'line-1',
    sourcePresent: true, sourceAlterId: 7, sourceFingerprint: 'original-source', version: 1,
    processingState: 'REVIEW_REQUIRED', voucherNumber: '2668/2026-27', voucherTypeName: 'GST SALE', voucherDate: '2026-11-24',
    jobReference: '900', serialReference: '101', partyName: buyer, itemName: 'PRINTED BOX', description: 'MATCHED BOX',
    challanNo: '2000', quantity: 100, reportOnly: true, flags: [{ code: 'party_name_mismatch', severity: 'block' }] };
  const order = { id: 1506, jobCardNo: 900, jobCardId: 100, partyName: request.partyName, itemName: 'MATCHED BOX', orderQty: '1000', pendingQty: '1000' };
  const entry = { id: 500, jobNo: 900, serialNumber: 101, jobCardId: 100, partyName: request.partyName, itemName: order.itemName, qty: '1000', date: '01/11/2026' };
  const db = memorySaveDb({ dispatch_lines: [row], dispatch_documents: [{ companyKey: row.companyKey, voucherGuid: row.voucherGuid }] });
  let writes = 0, recordedQty = 0;
  const audit = [], sent = [];
  const io = {
    recordManualDispatchPayloads: async payloads => {
      writes++; sent.push(...payloads);
      if (manualError) throw manualError;
      recordedQty += payloads.reduce((sum, payload) => sum + Number(payload.effectiveQty), 0);
      return { status: 200 };
    },
    lookupCandidatesForLine: async () => ({ orders: [order], jobCards: [], jobEntries: [entry] }),
    listDispatchOrders: async () => [order], findFmsEntries: async () => [entry],
    readDispatchItemBalance: async () => ({ dispatchedQty: balanceUpdated ? recordedQty : 0 }),
    findErpJobCards: async () => [{ jobCardNumber: 900 }],
    listDispatchTransactions: async () => [], getDispatchTransaction: async () => null,
    checkDispatchDuplicate: async () => null, dispatchWritesEnabled: () => true, dispatchWriteMode: () => 'legacy-batch',
    recordDispatchPayloads: async payloads => { writes++; sent.push(...payloads); return { status: 200 }; },
    verifyDispatchPayloads: async payloads => ({ complete: writes > 0 && manualVerified,
      verified: writes ? payloads.map(payload => ({ ...payload, id: 91 })) : [], missing: writes ? [] : payloads }),
    appendDispatchAudit: async (_db, _line, event) => audit.push(event),
  };
  const app = await applicationModule('src/lib/dispatch-processing.js', io,
    new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));
  const confirm = (options = {}, reviewer = actor) => app.saveDispatchOverride(db, String(row._id), { version: row.version, sameCustomer: request, ...options }, reviewer);
  return { row, order, entry, db, app, confirm, audit, sent, writes: () => writes, setManualError: error => { manualError = error; } };
}

test('direct manual submission rejects unmatched JOB/S.No before any ERP write', async () => {
  const h = await harness();
  h.row.reviewHold = { manualApprovalRequired: true, importId: 'unresolved-source' };
  h.row.flags = [{ code: 'missing_dispatch_order', severity: 'block' }, { code: 'sno_discrepancy_doc_vs_erp', severity: 'block' }];
  await assert.rejects(h.app.submitManualDispatchLine(h.db, String(h.row._id), { version: 1,
    corrections: { values: { jobCardNo: '9999', serialReference: '9998', quantity: 1001 }, note: 'OK' } }, actor), /one ERP item/);
  assert.equal(h.writes(), 0);
  assert.equal(h.row.quantity, 100);
});

test('ERP rejection retains manual approval and a corrected explicit resubmission gets a new attempt', async () => {
  const h = await harness({ manualError: Object.assign(Error('ERP refused this item'), { status: 422, unknownOutcome: false }) });
  h.row.partyName = request.partyName;
  const result = await h.app.submitManualDispatchLine(h.db, String(h.row._id), { version: 1 }, actor);
  assert.equal(h.writes(), 1);
  assert.equal(result.manualSubmission.status, 'REJECTED');
  assert.equal(result.processingState, 'REVIEW_REQUIRED');
  assert.equal(result.erpTransactionId, null);
  assert.match(result.lastTechnicalError, /ERP refused/);
  h.setManualError(null);
  const corrected = await h.app.submitManualDispatchLine(h.db, String(h.row._id), {
    version: result.version, corrections: { values: { jobCardNo: '900' } },
  }, actor);
  assert.equal(h.writes(), 2);
  assert.notEqual(corrected.attemptId, result.attemptId);
  assert.equal(corrected.processingState, 'POSTED');
});

test('uncertain manual submission records approval and retains verification rather than inventing success', async () => {
  const h = await harness({ manualError: Object.assign(Error('ERP timed out'), { status: 502, unknownOutcome: true }), manualVerified: false });
  h.row.partyName = request.partyName;
  const result = await h.app.submitManualDispatchLine(h.db, String(h.row._id), { version: 1 }, actor);
  assert.equal(result.manualSubmission.status, 'PENDING');
  assert.equal(result.processingState, 'VERIFICATION_REQUIRED');
  assert.equal(result.verifiedAt, null);
  assert.equal(h.writes(), 1);
});

test('manual submission links the current ERP item and only completes after the displayed quantity updates', async () => {
  const h = await harness(); h.row.partyName = request.partyName;
  const result = await h.app.submitManualDispatchLine(h.db, String(h.row._id), { version: 1 }, actor);
  assert.equal(result.processingState, 'POSTED');
  assert.equal(h.sent[0].jobCardId, 100);
  assert.equal(h.sent[0].dispatchOrderId, 1506);
  assert.equal(h.sent[0].isAdhoc, false);
  const stalled = await harness({ balanceUpdated: false }); stalled.row.partyName = request.partyName;
  const pending = await stalled.app.submitManualDispatchLine(stalled.db, String(stalled.row._id), { version: 1 }, actor);
  assert.equal(pending.processingState, 'VERIFICATION_REQUIRED');
  assert.equal(pending.manualSubmission.status, 'PENDING');
  assert.match(pending.lastTechnicalError, /JOB item dispatched quantity/);
  assert.equal(stalled.writes(), 1);
  const verified = await stalled.app.verifyDispatchLine(stalled.db, String(stalled.row._id), { actor });
  assert.equal(verified.processingState, 'VERIFICATION_REQUIRED');
  assert.equal(stalled.writes(), 1);
});

test('same-customer confirmation is audited, retains the Tally buyer and allows the normal guarded save', async () => {
  const h = await harness();
  const checked = await h.confirm();
  assert.equal(checked.processingState, 'READY_TO_POST');
  assert.equal(h.writes(), 0, 'confirmation/recheck must not post by itself');
  assert.equal(h.row.partyName, buyer);
  assert.equal(h.row.overrideHistory[0].buyerConfirmation.by.userId, actor.userId);
  assert.equal(effectiveDispatchSource(h.row).partyName, request.partyName);
  assert.ok(h.audit.some(event => /Reviewer confirmed the same customer/.test(event.message)));
  const posted = await h.app.postDispatchLine(h.db, String(h.row._id), { actor, expectedVersion: checked.version, manualPost: true });
  assert.equal(posted.processingState, 'POSTED');
  assert.equal(h.sent[0].partyName, request.partyName);
  assert.equal(h.row.partyName, buyer);
  assert.equal(h.writes(), 1);
  assert.equal(postingPartyMatches(buyer, request.partyName), false, 'no global alias was created');
});

test('explicit manual approval resolves buyer and excess quantity together, audits the reviewer and verifies the save', async () => {
  const h = await harness();
  h.row.quantity = 1001;
  const posted = await h.app.approveAndSubmitDispatchLine(h.db, String(h.row._id), { version: 1 }, actor);
  assert.equal(posted.processingState, 'POSTED');
  assert.equal(h.writes(), 1);
  assert.equal(h.sent[0].dispatchQty, '1001');
  assert.equal(h.sent[0].partyName, request.partyName);
  assert.equal(h.row.partyName, buyer);
  assert.equal(h.row.overrides.confirmQuantityException, true);
  assert.ok(h.audit.some(event => event.outcome === 'MANUAL_REVIEW_APPROVED' && event.actor.userId === actor.userId));
  assert.ok(h.row.overrideHistory.every(review => review.note.length >= 10));
});

test('manual approval rejects automated actors, stale reviews and unresolved ERP allocation without sending a write', async () => {
  const h = await harness();
  await assert.rejects(h.app.approveAndSubmitDispatchLine(h.db, String(h.row._id), { version: 1 }, { type: 'maintenance', userId: 'worker' }), /Sign in/);
  await assert.rejects(h.app.approveAndSubmitDispatchLine(h.db, String(h.row._id), { version: 0 }, actor), /changed/);
  h.row.serialReference = '9999';
  await assert.rejects(h.app.approveAndSubmitDispatchLine(h.db, String(h.row._id), { version: 1 }, actor), /S.No|not ready|allocation/i);
  assert.equal(h.writes(), 0);
});

test('a manually corrected JOB still requires live ERP confirmation before posting', async () => {
  const h = await harness();
  await assert.rejects(h.app.approveAndSubmitDispatchLine(h.db, String(h.row._id), {
    version: 1, corrections: { values: { jobCardNo: '9999' }, note: 'OK' },
  }, actor), /job card number was not confirmed by the live ERP/i);
  assert.equal(h.writes(), 0);
});

test('one manual approval completes source review before resolving buyer and quantity exceptions', async () => {
  const h = await harness();
  h.row.quantity = 1001;
  h.row.reviewHold = { manualApprovalRequired: true, importId: 'reviewed-import' };
  const posted = await h.app.approveAndSubmitDispatchLine(h.db, String(h.row._id), { version: 1 }, actor);
  assert.equal(posted.processingState, 'POSTED');
  assert.equal(h.row.reviewHold, undefined);
  assert.equal(h.row.sourceReviewApproval.actor.userId, actor.userId);
  assert.equal(h.row.overrides.confirmQuantityException, true);
  assert.equal(h.writes(), 1);
});

test('a brief OK note still records a complete manual quantity approval and submits the item', async () => {
  const h = await harness();
  h.row.quantity = 1001;
  const posted = await h.app.approveAndSubmitDispatchLine(h.db, String(h.row._id), {
    version: 1, corrections: { note: 'OK' },
  }, actor);
  assert.equal(posted.processingState, 'POSTED');
  assert.equal(h.writes(), 1);
  assert.match(h.row.overrides.note, /OK/);
  assert.ok(h.row.overrides.note.length >= 10);
});

test('confirmation expires when source identity or selected allocation changes', async () => {
  const h = await harness(); await h.confirm();
  for (const changes of [{ sourceAlterId: 8 }, { sourceFingerprint: 'new-source' }, { partyName: 'OTHER BUYER' },
    { companyKey: 'other' }, { voucherGuid: 'other' }, { _id: new ObjectId() },
    { overrides: { ...h.row.overrides, values: { ...h.row.overrides.values, jobCardNo: '901' } } },
    { overrides: { ...h.row.overrides, values: { ...h.row.overrides.values, serialReference: '102' } } },
    { overrides: { ...h.row.overrides, values: { ...h.row.overrides.values, orderId: 1507 } } }]) {
    const changed = { ...h.row, ...changes };
    assert.equal(effectiveDispatchSource(changed).partyName, changed.partyName);
  }
});

test('confirmation rejects changed ERP identity, wrong actor, active attempts and direct buyer edits', async () => {
  for (const change of [h => { h.order.partyName = 'NEW BUYER'; }, h => { h.order.jobCardNo = 901; },
    h => { h.entry.serialNumber = 102; }, h => { h.order.jobCardId = 999; }]) {
    const h = await harness(); change(h);
    await assert.rejects(h.confirm(), /allocation changed/);
    assert.equal(h.row.overrides, undefined); assert.equal(h.writes(), 0);
  }
  const h = await harness();
  await assert.rejects(h.confirm({}, { type: 'system' }), /while signed in/);
  await assert.rejects(h.confirm({ values: { partyName: 'ANY BUYER' } }), /same-customer confirmation/);
  h.row.attemptId = 'uncertain';
  await assert.rejects(h.confirm(), /unposted/);
});

test('customer confirmation does not override quantity limits or later ERP product changes', async () => {
  const h = await harness();
  h.row.quantity = 1001;
  const checked = await h.confirm();
  assert.equal(checked.processingState, 'REVIEW_REQUIRED');
  assert.ok(checked.flags.some(flag => ['qty_exceeds_order', 'qty_exceeds_pending'].includes(flag.code)));
  assert.equal(h.writes(), 0);
  const other = await harness(); await other.confirm();
  other.order.itemName = 'ANOTHER BOX';
  const result = await other.app.evaluateDispatchLine(other.db, other.row._id, { autoPost: false });
  assert.equal(result.processingState, 'REVIEW_REQUIRED');
  assert.ok(result.flags.some(flag => flag.code === 'buyer_confirmation_changed'));
  assert.equal(other.writes(), 0);
});

test('the confirmation option is limited to one matching unposted order', () => {
  const row = { id: 'a', processingState: 'REVIEW_REQUIRED', jobReference: '900',
    flags: [{ code: 'party_name_mismatch', severity: 'block' }],
    proposedPayloads: [{ dispatchOrderId: 1506, partyName: request.partyName, jobCardNo: 900 }] };
  assert.deepEqual(dispatchBuyerConfirmationOption(row), request);
  assert.equal(dispatchBuyerConfirmationOption({ ...row, erpTransactionId: 91 }), null);
  assert.equal(dispatchBuyerConfirmationOption({ ...row, flags: [] }), null);
  assert.equal(dispatchBuyerConfirmationOption(row, { jobCardNo: '901' }), null);
  assert.equal(dispatchBuyerConfirmationOption({ ...row, proposedPayloads: [...row.proposedPayloads, ...row.proposedPayloads] }), null);
});
