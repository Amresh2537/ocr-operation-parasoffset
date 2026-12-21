import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb, matches } from './helpers/memory-save-db.mjs';
import { transactionMatchesPayload } from '../src/lib/dispatch-rules.mjs';
import { effectiveDispatchSource, dispatchSourceState } from '../src/lib/dispatch-effective-source.mjs';
import { setPostingRule } from '../src/lib/dispatch-posting-rules.mjs';
import { saveStandingInstruction } from '../src/lib/dispatch-standing-instructions.mjs';

const party = 'Penguin Random House India Pvt. Ltd.';
const order = { id: 42, jobCardNo: 1310, partyName: party, itemName: 'Penguin Printed Book', orderQty: '3000', pendingQty: '3000', poNo: '4500049929' };
async function fixture({ postedDn = false, timeout = false, wrongParty = false, nonbillableReadback = false, projectedReadback = false, existingNonbillable = false, changeInvoiceBeforeWrite = false, changeChargeBeforeWrite = false, changeChargeAfterDelivery = false, split = false } = {}) {
  const common = { companyKey: 'paras', sourcePresent: true, sourceAlterId: 1, version: 1, processingState: 'REVIEW_REQUIRED',
    reportOnly: true, syncMode: 'RECONCILIATION', sourceKind: 'tally-sheet', bridgeId: 'google-sheet-import',
    voucherDate: '2026-11-18', partyName: party, itemName: order.itemName, quantity: 3005, unit: 'Nos',
    jobReference: '1310', serialReference: '2582', challanNo: '', invoiceContext: { dispatchDocumentNumber: '1971' },
    sourceOriginal: { challanNo: '' }, reviewHold: { manualApprovalRequired: true, reason: 'Google Sheet source awaits verified reconciliation before ERP posting.' } };
  const dn = { ...common, _id: new ObjectId(), voucherGuid: 'dn1402', voucherNumber: 'POPL/1402/26-27', voucherTypeName: 'Delivery Challan', processingState: 'SOURCE_OPTIONAL' };
  const invoice = { ...common, _id: new ObjectId(), voucherGuid: 'invoice2565', voucherNumber: '2565/2026-27', voucherTypeName: 'GST SALE',
    linkedDnNos: dn.voucherNumber, rate: '10', amount: '30050', invoiceBilling: { jobValue: '30050' } };
  const candidateOrders = split ? [{ ...order, orderQty: '2000' }, { ...order, id: 43, orderQty: '1000' }] : [order];
  if (split) for (const row of [dn, invoice]) row.overrides = { values: {}, quantitySplits: [{ orderId: 42, quantity: 2000 }, { orderId: 43, quantity: 1005 }], note: 'Confirmed order allocation' };
  const db = memorySaveDb({ dispatch_lines: [dn, invoice], dispatch_documents: [dn, invoice].map(row => ({ companyKey: row.companyKey,
    voucherGuid: row.voucherGuid, voucherNumber: row.voucherNumber, voucherDate: row.voucherDate, voucherTypeName: row.voucherTypeName, documentState: 'RECEIVED' })) });
  const collection = db.collection.bind(db);
  db.collection = name => ({ ...collection(name), countDocuments: async query => (db.state[name] || []).filter(row => matches(row, query)).length });
  let ledger = postedDn ? [{ id: 77, dispatchOrderId: 42, jobCardNo: 1310, partyName: wrongParty ? 'Wrong Buyer' : party,
    itemName: order.itemName, challanNo: '1971', dnNo: dn.voucherNumber, invoiceNo: '', dispatchType: 'Delivery Note',
    dispatchDate: dn.voucherDate, dispatchQty: '3005', effectiveQty: '3005', rate: '0', jobValue: '0', isAdhoc: true, isBillable: !existingNonbillable }] : [];
  const calls = [], audits = [];
  const currentOrders = () => candidateOrders.map(order => ({ ...order, pendingQty: String(Number(order.orderQty)
    - ledger.filter(tx => Number(tx.dispatchOrderId) === Number(order.id)).reduce((sum, tx) => sum + Number(tx.effectiveQty), 0)) }));
  const list = async filter => ledger.filter(tx => Object.entries(filter).every(([key, value]) => String(tx[key]) === String(value)));
  const api = await applicationModule('src/lib/dispatch-processing.js', {
    dispatchWritesEnabled: () => true, dispatchWriteMode: () => 'legacy-batch',
    appendDispatchAudit: async (_db, row, event) => audits.push({ row: structuredClone(row), event }),
    listDispatchTransactions: async filter => (await list(filter)).map(tx => {
      if (!projectedReadback) return tx;
      const copy = { ...tx }; delete copy.isBillable; delete copy.linkedDnNos; return copy;
    }),
    getDispatchTransactionById: async id => ({ ...ledger.find(row => row.id === Number(id)) }),
    readDispatchTransactionDetails: async tx => ({ ...ledger.find(row => row.id === tx.id) }),
    getDispatchTransaction: async challan => ledger.find(tx => tx.challanNo === challan) || null,
    checkDispatchDuplicate: async () => null,
    lookupCandidatesForLine: async () => ({ orders: currentOrders(), jobCards: [],
      jobEntries: [{ serialNumber: 2582, jobNo: 1310, itemName: order.itemName, poNumber: order.poNo }] }),
    listDispatchOrders: async () => {
      if (changeInvoiceBeforeWrite) db.state.dispatch_lines.find(row => String(row._id) === String(invoice._id)).version++;
      if (changeChargeBeforeWrite) db.state.dispatch_lines.find(row => row.voucherGuid === invoice.voucherGuid && row.quantityRole === 'charge_only').version++;
      return currentOrders();
    },
    verifyDispatchPayloads: async (payloads, options) => {
      const verified = payloads.flatMap(payload => ledger.filter(tx => transactionMatchesPayload(tx, payload, options)));
      return { complete: verified.length === payloads.length, verified, missing: payloads.filter(payload => !ledger.some(tx => transactionMatchesPayload(tx, payload, options))) };
    },
    recordDispatchPayloads: async payloads => {
      calls.push({ method: 'POST', payloads }); ledger.push(...payloads.map((payload, i) => ({ ...payload, id: 77 + i })));
      if (changeChargeAfterDelivery) db.state.dispatch_lines.find(row => row.voucherGuid === invoice.voucherGuid && row.quantityRole === 'charge_only').version++;
      return {};
    },
    patchDispatchTransaction: async (id, patch) => { calls.push({ method: 'PATCH', id, patch }); if (timeout) throw Error('Timeout'); Object.assign(ledger.find(tx => tx.id === id), patch, nonbillableReadback ? { isBillable: false } : {}); },
  }, new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));
  return { db, dn, invoice, api, calls, audits, ledger: () => ledger };
}

test('Penguin invoice-first posts one 3005 dispatch with challan 1971 and both document numbers; later DN does not repost', async () => {
  const f = await fixture();
  const result = await f.api.postDispatchLine(f.db, f.invoice._id, { actor: { type: 'mcp', userId: 'owner' }, expectedVersion: 1 });
  assert.equal(result.processingState, 'POSTED', JSON.stringify(result.flags));
  assert.equal(f.ledger().length, 1);
  assert.equal(f.ledger()[0].invoiceNo, '2565/2026-27');
  assert.equal(f.ledger()[0].dnNo, 'POPL/1402/26-27');
  assert.equal(f.ledger()[0].challanNo, '1971');
  assert.equal(f.ledger()[0].effectiveQty, '3005');
  assert.equal(f.calls[0].payloads[0].isBillable, true);
  assert.equal(f.calls[0].payloads[0].jobValue, undefined);
  assert.equal(f.calls[0].payloads[0].rate, undefined);
  assert.equal(f.calls.find(call => call.method === 'PATCH').patch.isBillable, true);
  assert.equal(f.calls[0].payloads[0].isAdhoc, true);
  assert.ok(f.audits.some(a => a.row.postingRuleAudit?.some(rule => rule.tolerancePercent === 5 && rule.orderQty === 3000 && rule.requestedQty === 3005)));
  const dn = f.db.state.dispatch_lines[0];
  await f.api.postDispatchLine(f.db, dn._id, { actor: { type: 'mcp', userId: 'owner' }, expectedVersion: dn.version });
  assert.equal(f.calls.filter(call => call.method === 'POST').length, 1);
});
test('an already-posted DN accepts invoice linking without any additional quantity write', async () => {
  const f = await fixture({ postedDn: true });
  const result = await f.api.postDispatchLine(f.db, f.invoice._id, { actor: { type: 'mcp', userId: 'owner' }, expectedVersion: 1 });
  assert.equal(result.processingState, 'POSTED');
  assert.equal(f.calls.filter(call => call.method === 'POST').length, 0);
  assert.equal(f.ledger().reduce((sum, tx) => sum + Number(tx.effectiveQty), 0), 3005);
});

test('standing instructions apply to linked invoice attachment before any physical or billing write', async () => {
  const f = await fixture({ postedDn: true });
  await saveStandingInstruction(f.db, { companyKey: 'paras', ruleId: 'invoice-po-required', version: 0, active: true, mode: 'enforced',
    instruction: 'Require an invoice PO before billing a delivery.', conditions: [{ target: 'payload', field: 'dispatchType', operator: 'equals', value: 'Only for Invoice' }],
    actions: [{ kind: 'require_fields', fields: ['poNumber'], message: 'Invoice PO required before linking.' }], note: 'User standing instruction' },
  { type: 'mcp', userId: 'owner' });
  await assert.rejects(f.api.postDispatchLine(f.db, f.invoice._id, { actor: { type: 'mcp', userId: 'owner' }, expectedVersion: 1 }), /unresolved|Invoice PO/);
  assert.equal(f.calls.length, 0);
});
test('unknown invoice-link outcome remains verification-required and a second post never resends PATCH or creates quantity', async () => {
  const f = await fixture({ timeout: true });
  const result = await f.api.postDispatchLine(f.db, f.invoice._id, { actor: { type: 'mcp', userId: 'owner' }, expectedVersion: 1 });
  assert.equal(result.processingState, 'VERIFICATION_REQUIRED');
  const before = f.calls.length;
  await f.api.postDispatchLine(f.db, result._id, { actor: { type: 'mcp', userId: 'owner' }, expectedVersion: result.version });
  assert.equal(f.calls.length, before);
  assert.equal(f.ledger().length, 1);
});
test('legacy DN corrections are accepted, reflected effectively and preserve the immutable source', async () => {
  const f = await fixture();
  f.db.state.dispatch_lines[0].serialReference = '2686';
  f.db.state.dispatch_lines[0].description = 'S.No 2686 JOB: 1310';
  const result = await f.api.saveDispatchOverride(f.db, f.dn._id, { version: 1, values: { challanNo: '1971', serialReference: '2582' }, note: 'Verified original DN' }, { type: 'mcp', userId: 'owner' });
  assert.equal(result.processingState, 'READY_TO_POST');
  assert.equal(effectiveDispatchSource(result).challanNo, '1971');
  assert.equal(f.db.state.dispatch_lines[0].sourceOriginal.challanNo, '');
  assert.equal(f.db.state.dispatch_lines[0].serialReference, '2686');
  assert.equal(effectiveDispatchSource(result).serialReference, '2582');
});
test('a wrong-party ERP DN cannot be linked or bypassed by a tolerance rule', async () => {
  const f = await fixture({ postedDn: true, wrongParty: true });
  await assert.rejects(f.api.postDispatchLine(f.db, f.invoice._id, { actor: { type: 'mcp', userId: 'owner' }, expectedVersion: 1 }), /delivery|party|match/i);
  assert.equal(f.calls.length, 0);
});

test('disabling a rule after evaluation blocks the fresh ERP write and releases its unsent queue intent', async () => {
  const f = await fixture();
  const ready = await f.api.evaluateDispatchLine(f.db, f.dn._id, { actor: { type: 'mcp', userId: 'owner' } });
  assert.equal(ready.processingState, 'READY_TO_POST');
  await setPostingRule(f.db, { companyKey: 'paras', partyName: party, version: 1, tolerancePercent: 5, active: false, note: 'Approval withdrawn' }, {});
  const result = await f.api.postDispatchLine(f.db, ready._id, { actor: { type: 'mcp', userId: 'owner' }, expectedVersion: ready.version });
  assert.equal(result.processingState, 'REVIEW_REQUIRED');
  assert.equal(result.attemptId, null);
  assert.match(result.flags[0].reason, /ordered 3000.*requested 3005.*allowed 3000/);
  assert.equal(f.calls.length, 0);
});

test('a Penguin quantity above 105% is held before creating either member of the pair', async () => {
  const f = await fixture();
  f.db.state.dispatch_lines.forEach(row => { row.quantity = 3151; });
  await assert.rejects(f.api.postDispatchLine(f.db, f.invoice._id, { actor: { type: 'mcp', userId: 'owner' }, expectedVersion: 1 }), /quantity|conflict/i);
  assert.equal(f.calls.length, 0);
  assert.equal(f.ledger().length, 0);
});

test('physical optional-accounting DNs are dispatchable; optional sales drafts and cancelled documents remain excluded', () => {
  const dn = { voucherTypeName: 'Delivery Challan', isOptional: true, lines: [{ quantity: 3005 }] };
  assert.equal(dispatchSourceState(dn), 'UNPROCESSED');
  assert.equal(dispatchSourceState({ ...dn, voucherTypeName: 'GST SALE' }), 'SOURCE_OPTIONAL');
  assert.equal(dispatchSourceState({ ...dn, isCancelled: true }), 'SOURCE_CANCELLED');
  assert.equal(dispatchSourceState({ ...dn, lines: [{ quantity: 0 }] }), 'SOURCE_OPTIONAL');
});

test('an invoice DN link saved as a correction is used for pairing and local duplicate checks', async () => {
  const f = await fixture();
  const invoice = f.db.state.dispatch_lines[1];
  invoice.overrides = { values: { linkedDnNos: invoice.linkedDnNos, challanNo: '1971' } };
  invoice.linkedDnNos = '';
  const result = await f.api.postDispatchLine(f.db, invoice._id, { actor: { type: 'mcp', userId: 'owner' }, expectedVersion: invoice.version });
  assert.equal(result.processingState, 'POSTED');
  assert.equal(f.ledger().length, 1);
  assert.equal(f.ledger()[0].effectiveQty, '3005');
});

test('a nonbillable ERP readback cannot mark the linked invoice posted or cause a duplicate resend', async () => {
  const f = await fixture({ nonbillableReadback: true });
  const result = await f.api.postDispatchLine(f.db, f.invoice._id, { actor: { type: 'mcp', userId: 'owner' }, expectedVersion: 1 });
  assert.equal(result.processingState, 'VERIFICATION_REQUIRED');
  assert.match(result.lastTechnicalError, /nonbillable.*audited billing correction/);
  assert.ok(!result.flags.some(flag => flag.code === 'dn_referenced_never_written'));
  const calls = f.calls.length;
  await f.api.verifyDispatchLine(f.db, result._id, { actor: { type: 'mcp', userId: 'owner' } });
  assert.equal(f.calls.length, calls);
  assert.equal(f.ledger().length, 1);
});

test('a physically verified pair retires stale source/DN warnings while preserving real pending billing and unrelated flags', async () => {
  const f = await fixture({ nonbillableReadback: true });
  const result = await f.api.postDispatchLine(f.db, f.invoice._id, { actor: { type: 'mcp', userId: 'owner' }, expectedVersion: 1 });
  const row = f.db.state.dispatch_lines.find(row => String(row._id) === String(result._id));
  row.flags.push(...['tally_sheet_review', 'source_manual_review', 'dn_referenced_never_written'].map(code => ({ code, severity: 'block', reason: 'Stale review warning' })),
    { code: 'unrelated_guard', severity: 'block', reason: 'Retain this independent guard' });
  const calls = f.calls.length;
  const verified = await f.api.verifyDispatchLine(f.db, row._id, { actor: { type: 'mcp', userId: 'owner' } });
  assert.equal(verified.processingState, 'VERIFICATION_REQUIRED');
  assert.deepEqual(verified.flags.filter(flag => flag.severity === 'block').map(flag => flag.code), ['unrelated_guard']);
  assert.match(verified.postingStatus.reason, /nonbillable/);
  const again = await f.api.verifyDispatchLine(f.db, verified._id, { actor: { type: 'mcp', userId: 'owner' } });
  assert.equal(again.version, verified.version);
  assert.equal(f.calls.length, calls);
});

test('stale-warning cleanup cannot hide a changed physical delivery or genuine source conflicts', async () => {
  for (const changed of ['quantity', 'source']) {
    const f = await fixture({ nonbillableReadback: true });
    const result = await f.api.postDispatchLine(f.db, f.invoice._id, { actor: { type: 'mcp', userId: 'owner' }, expectedVersion: 1 });
    const row = f.db.state.dispatch_lines.find(row => String(row._id) === String(result._id));
    row.flags.push({ code: 'dn_referenced_never_written', severity: 'block', reason: 'Keep until physical/source identity is verified' });
    if (changed === 'quantity') f.ledger()[0].effectiveQty = '1';
    else row.tallySheetEvidence = { conflicts: [{ existing: '1310', incoming: '9999' }] };
    const verified = await f.api.verifyDispatchLine(f.db, row._id, { actor: { type: 'mcp', userId: 'owner' } });
    assert.equal(verified.processingState, 'VERIFICATION_REQUIRED');
    assert.ok(verified.flags.some(flag => flag.code === 'dn_referenced_never_written'));
  }
});

test('service projection omissions are verified from native ERP history without sending another dispatch', async () => {
  const f = await fixture({ projectedReadback: true });
  const result = await f.api.postDispatchLine(f.db, f.invoice._id, { actor: { type: 'mcp', userId: 'owner' }, expectedVersion: 1 });
  assert.equal(result.processingState, 'POSTED');
  assert.equal(result.erpTransactions[0].isBillable, true);
  assert.equal(result.erpTransactions[0].linkedDnNos, f.dn.voucherNumber);
  assert.equal(f.calls.filter(call => call.method === 'POST').length, 1);
});

test('an existing nonbillable excess DN becomes billable on the same primary key without another dispatch', async () => {
  const f = await fixture({ postedDn: true, existingNonbillable: true });
  const result = await f.api.postDispatchLine(f.db, f.invoice._id, { actor: { type: 'mcp', userId: 'owner' }, expectedVersion: 1 });
  assert.equal(result.processingState, 'POSTED');
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].method, 'PATCH');
  assert.equal(f.calls[0].id, 77);
  assert.equal(f.calls[0].patch.isBillable, true);
  assert.equal(f.ledger().length, 1);
  assert.equal(f.ledger()[0].invoiceNo, '2565/2026-27');
  assert.equal(f.ledger()[0].effectiveQty, '3005');
});

test('an invoice changed during delivery preflight cannot authorize a billable DN write', async () => {
  const f = await fixture({ changeInvoiceBeforeWrite: true });
  await assert.rejects(f.api.postDispatchLine(f.db, f.invoice._id, { actor: { type: 'mcp', userId: 'owner' }, expectedVersion: 1 }), /Delivery write needs verification/);
  assert.equal(f.calls.length, 0);
  assert.equal(f.ledger().length, 0);
});

function addPacking(f) {
  const invoice = f.db.state.dispatch_lines.find(row => row.voucherGuid === f.invoice.voucherGuid);
  invoice.invoiceBilling = { jobValue: '30150', printingValue: '30050', packingValue: '100' };
  f.db.state.dispatch_lines.push({ ...structuredClone(invoice), _id: new ObjectId(), quantityRole: 'charge_only', itemName: 'Packing charges', quantity: 0, amount: '100', invoiceBilling: undefined });
}

test('paired invoice attachment includes the verified packing allocation once', async () => {
  const f = await fixture(); addPacking(f);
  const result = await f.api.postDispatchLine(f.db, f.invoice._id, { actor: { type: 'mcp', userId: 'owner' }, expectedVersion: 1 });
  assert.equal(result.processingState, 'POSTED');
  assert.equal(f.ledger()[0].jobValue, '30150.00');
  assert.equal(f.ledger().length, 1);
  assert.equal(f.ledger()[0].effectiveQty, '3005');
});

test('a charge changed during delivery preflight cannot authorize an outdated paired invoice', async () => {
  const f = await fixture({ changeChargeBeforeWrite: true }); addPacking(f);
  await assert.rejects(f.api.postDispatchLine(f.db, f.invoice._id, { actor: { type: 'mcp', userId: 'owner' }, expectedVersion: 1 }), /Delivery write needs verification/);
  assert.equal(f.calls.length, 0);
});

test('a stale prepared invoice value cannot post after the printed item amount changes', async () => {
  const f = await fixture();
  f.db.state.dispatch_lines.find(row => row.voucherGuid === f.invoice.voucherGuid).amount = '40000';
  await assert.rejects(f.api.postDispatchLine(f.db, f.invoice._id, { actor: { type: 'mcp', userId: 'owner' }, expectedVersion: 1 }), /printed item value/);
  assert.equal(f.calls.length, 0);
});

test('a charge changed after physical delivery is held before invoice PATCH', async () => {
  const f = await fixture({ changeChargeAfterDelivery: true }); addPacking(f);
  await assert.rejects(f.api.postDispatchLine(f.db, f.invoice._id, { actor: { type: 'mcp', userId: 'owner' }, expectedVersion: 1 }), /source changed before linking/);
  assert.equal(f.calls.filter(call => call.method === 'POST').length, 1);
  assert.equal(f.calls.filter(call => call.method === 'PATCH').length, 0);
});

test('eventual ERP success verifies the original write without approving a newer source or cancellation', async () => {
  for (const change of ['fingerprint', 'amount', 'source-conflict', 'removed', 'cancelled', 'charge']) {
    const f = await fixture({ timeout: true });
    const pending = await f.api.postDispatchLine(f.db, f.invoice._id, { actor: { type: 'mcp', userId: 'owner' }, expectedVersion: 1 });
    const row = f.db.state.dispatch_lines.find(row => String(row._id) === String(pending._id));
    Object.assign(f.ledger()[0], row.pairedWrite.plans[0].patch);
    if (change === 'fingerprint') row.sourceFingerprint = 'new-source-revision';
    if (change === 'amount') row.amount = '40000';
    if (change === 'source-conflict') row.tallySheetEvidence = { conflicts: [{ existing: '3005', incoming: '4000' }] };
    if (change === 'removed') row.sourcePresent = false;
    if (change === 'cancelled') f.db.state.dispatch_documents.find(doc => doc.voucherGuid === row.voucherGuid).documentState = 'SOURCE_CANCELLED';
    if (change === 'charge') f.db.state.dispatch_lines.push({ ...structuredClone(row), _id: new ObjectId(), quantityRole: 'charge_only', amount: '100' });
    row.version++;
    const calls = f.calls.length;
    const result = await f.api.verifyDispatchLine(f.db, row._id, { actor: { type: 'mcp', userId: 'owner' } });
    assert.equal(result.processingState, change === 'removed' ? 'SOURCE_REMOVED' : change === 'cancelled' ? 'SOURCE_CANCELLED' : 'SOURCE_CHANGED_AFTER_POST', change);
    assert.equal(result.erpTransactionId, 77);
    assert.ok(result.pairedWrite.verifiedAt);
    assert.ok(result.flags.some(flag => flag.code === 'source_changed_after_post'));
    assert.equal(f.calls.length, calls);
    assert.equal(f.ledger().length, 1);
  }
});

test('an approved two-order quantity split attaches the printed invoice value once across both existing deliveries', async () => {
  const f = await fixture({ split: true });
  const result = await f.api.postDispatchLine(f.db, f.invoice._id, { actor: { type: 'mcp', userId: 'owner' }, expectedVersion: 1 });
  assert.equal(result.processingState, 'POSTED');
  assert.deepEqual(f.ledger().map(tx => tx.jobValue), ['20000.00', '10050.00']);
  assert.equal(f.ledger().reduce((sum, tx) => sum + Number(tx.effectiveQty), 0), 3005);
  assert.equal(f.calls.filter(call => call.method === 'POST').length, 1);
  assert.equal(f.calls.filter(call => call.method === 'PATCH').length, 2);
});

test('a missing verification plan cannot approve an unknown invoice or create a replacement', async () => {
  const f = await fixture({ timeout: true });
  const pending = await f.api.postDispatchLine(f.db, f.invoice._id, { actor: { type: 'mcp', userId: 'owner' }, expectedVersion: 1 });
  const row = f.db.state.dispatch_lines.find(row => String(row._id) === String(pending._id));
  row.pairedWrite.plans = [];
  const calls = f.calls.length;
  await assert.rejects(f.api.verifyDispatchLine(f.db, row._id, { actor: { type: 'mcp', userId: 'owner' } }), /verification plan is missing/);
  assert.equal(row.processingState, 'VERIFICATION_REQUIRED');
  assert.equal(f.calls.length, calls);
});

test('charge metadata refresh alone does not turn a verified unchanged invoice into a source revision', async () => {
  const f = await fixture({ timeout: true }); addPacking(f);
  const pending = await f.api.postDispatchLine(f.db, f.invoice._id, { actor: { type: 'mcp', userId: 'owner' }, expectedVersion: 1 });
  const row = f.db.state.dispatch_lines.find(row => String(row._id) === String(pending._id));
  Object.assign(f.ledger()[0], row.pairedWrite.plans[0].patch);
  const charge = f.db.state.dispatch_lines.find(row => row.quantityRole === 'charge_only');
  charge.version++; charge.processingState = 'CONTEXT_ONLY';
  const result = await f.api.verifyDispatchLine(f.db, row._id, { actor: { type: 'mcp', userId: 'owner' } });
  assert.equal(result.processingState, 'POSTED');
  assert.equal(f.ledger()[0].jobValue, '30150.00');
});
