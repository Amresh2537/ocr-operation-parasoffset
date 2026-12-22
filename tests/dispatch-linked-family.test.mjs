import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { planLinkedInvoiceFamily } from '../src/lib/dispatch-linked-family.mjs';
import { effectiveDispatchSource } from '../bridge/dispatch-references.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { transactionMatchesPayload, fmsDispatchAllocation } from '../src/lib/dispatch-rules.mjs';

const partyName = 'ALL INDIA S S JAIN CONFERENCE';
const itemName = 'JAIN PRAKASH WEEKLY NEWS PAPER NOVEMBER 3RD ISSUE 2026';
const fms = { id: 18238, jobNo: 1587, serialNumber: 3036, jobCardId: 1688, itemName, partyName, qty: '25070', date: '17/11/2026' };
let ledger, writes, uncertainInvoice, placeholderOrders;
const services = {
  dispatchWritesEnabled: () => true, dispatchWriteMode: () => 'legacy-batch',
  findFmsEntries: async () => [structuredClone(fms)], findErpJobCards: async () => [{ jobCardNumber: 1587 }],
  listDispatchOrders: async () => placeholderOrders && ledger.length ? [{ id: 2125, jobCardNo: 1587, jobCardId: 1688, itemName, partyName,
    orderQty: '0', pendingQty: '0', dispatchQty: String(ledger.reduce((sum, tx) => sum + Number(tx.effectiveQty), 0)) }] : [],
  lookupCandidatesForLine: async source => ({ orders: await services.listDispatchOrders(), jobCards: [], jobEntries: source.jobReference ? [structuredClone(fms)] : [] }),
  listDispatchTransactions: async filters => structuredClone(ledger.filter(tx => Object.entries(filters || {}).every(([key, value]) =>
    key === 'challanNo' ? String(value).split(/[,\s]+/).includes(tx.challanNo) : key === 'jobCardNo' ? Number(tx[key]) === Number(value) : tx[key] === value))),
  getDispatchTransaction: async challan => structuredClone(ledger.find(tx => tx.challanNo === challan) || null),
  checkDispatchDuplicate: async input => ({ challanExists: ledger.some(tx => String(input.challanNo || '').split(/[,\s]+/).includes(tx.challanNo)),
    invoiceExists: Boolean(input.invoiceNo && ledger.some(tx => tx.invoiceNo === input.invoiceNo)), dnExists: Boolean(input.dnNo && ledger.some(tx => tx.dnNo === input.dnNo)) }),
  recordDispatchPayloads: async payloads => { writes.push(structuredClone(payloads)); ledger.push(...payloads.map(payload => ({ ...payload, id: 100 + ledger.length }))); return { status: 200 }; },
  recordManualDispatchPayloads: async payloads => {
    const result = await services.recordDispatchPayloads(payloads);
    for (const payload of payloads) for (const id of payload.linkedDnIds || []) ledger.find(tx => tx.id === id).invoiceNo = payload.invoiceNo;
    return result;
  },
  patchDispatchTransaction: async (id, patch) => {
    writes.push([{ id, ...structuredClone(patch) }]);
    Object.assign(ledger.find(tx => tx.id === id), patch);
    if (uncertainInvoice && ledger.every(tx => tx.invoiceNo)) throw Object.assign(Error('timeout after billing update'), { unknownOutcome: true });
    return { status: 200 };
  },
  getDispatchTransactionById: async id => {
    const tx = structuredClone(ledger.find(tx => tx.id === id));
    return uncertainInvoice && tx?.invoiceNo ? { ...tx, jobValue: '0' } : tx;
  },
  verifyDispatchPayloads: async (payloads, options) => {
    if (uncertainInvoice && payloads.some(payload => payload.dispatchType === 'Only for Invoice')) return { complete: false, verified: [], missing: payloads };
    const verified = payloads.map(payload => ledger.find(tx => transactionMatchesPayload(tx, payload, options))).filter(Boolean);
    return { complete: verified.length === payloads.length, verified: structuredClone(verified), missing: payloads.filter(payload => !ledger.some(tx => transactionMatchesPayload(tx, payload, options))) };
  },
  readDispatchItemBalance: async () => ({ dispatchedQty: ledger.reduce((sum, tx) => sum + Number(tx.effectiveQty), 0) }),
  appendDispatchAudit: async () => {},
};
const overrides = new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']);
const processing = await applicationModule('src/lib/dispatch-processing.js', services, overrides);
const queue = await applicationModule('src/lib/dispatch-received-push.js', services, overrides);
const familyService = await applicationModule('src/lib/dispatch-linked-family.js', services, overrides);
const actor = { type: 'user', userId: 'reviewer' };
function fixture() {
  ledger = []; writes = []; uncertainInvoice = false; placeholderOrders = false;
  const base = { companyKey: 'paras', sourcePresent: true, sourceKind: 'tally-sheet', bridgeId: 'google-sheet-import',
    sourceLineIndex: 0, quantityRole: 'physical_item', version: 1, partyName, itemName: 'PRINTED SHEETS', voucherDate: '2026-11-17',
    jobReference: '', serialReference: '', unit: 'Nos', rate: 5.25, syncMode: 'LIVE', reportOnly: false, attemptId: null, erpTransactionId: null };
  const invoice = { ...base, _id: new ObjectId(), voucherGuid: 'invoice', voucherNumber: '2561/2026-27', voucherTypeName: 'GST SALE',
    processingState: 'REVIEW_REQUIRED', sourceFingerprint: 'invoice-source', description: `${itemName}\n??? :-35\n62BX400 + 1BX241 + 1PKTX29`,
    challanNo: '1964, 1969', linkedDnNos: 'POPL/1397/26-27, POPL/1399/26-27', quantity: 25070, amount: 131617.5,
    invoiceBilling: { calculationVersion: 2, mode: 'verified-linked-delivery-value-only', jobValue: '131617.50', additionalPhysicalQuantity: 0 } };
  const notes = [29, 25041].map((quantity, index) => ({ ...base, _id: new ObjectId(), voucherGuid: `dn-${index}`, voucherNumber: `POPL/${index ? 1399 : 1397}/26-27`,
    voucherTypeName: 'Delivery Challan', processingState: 'SOURCE_OPTIONAL', sourceFingerprint: `dn-source-${index}`,
    description: 'JAIN PRAKASH WEKLY\nNEWS PAPER\nNOVEMBER 2026\n3RD ISSUE\n??? :-35', quantity, amount: quantity * 5.25, challanNo: index ? '1969' : '1964' }));
  const rows = [invoice, ...notes];
  const db = memorySaveDb({ dispatch_lines: rows, dispatch_documents: rows.map(row => ({ companyKey: row.companyKey, voucherGuid: row.voucherGuid,
    voucherNumber: row.voucherNumber, voucherTypeName: row.voucherTypeName, voucherDate: row.voucherDate, documentState: row.processingState === 'SOURCE_OPTIONAL' ? 'SOURCE_OPTIONAL' : 'RECEIVED' })) });
  return { db, invoice, notes };
}
test('Jain 2561 family uniquely resolves missing references from 29 + 25041 and the exact same-year FMS title', () => {
  const { invoice, notes } = fixture();
  const plan = planLinkedInvoiceFamily([invoice], notes, [fms]);
  assert.equal(plan.jobCardNo, '1587'); assert.equal(plan.serialReference, '3036'); assert.equal(plan.totalQuantity, 25070);
  assert.deepEqual(plan.references, ['POPL/1397/26-27', 'POPL/1399/26-27']);
  assert.equal(invoice.jobReference, ''); assert.equal(notes[0].serialReference, '');
});
test('automatic inference refuses another edition, customer, JC, financial year, quantity, missing DN, challan or ambiguous FMS', () => {
  for (const mutate of [
    f => { f.notes[0].description = f.notes[0].description.replace('3RD', '4TH'); },
    f => { f.notes[0].partyName = 'OTHER CUSTOMER'; }, f => { f.notes[0].jobReference = '1636'; },
    f => { f.notes[0].quantity = 30; }, f => { f.notes.pop(); }, f => { f.notes[0].challanNo = '9999'; },
  ]) { const f = fixture(); mutate(f); assert.equal(planLinkedInvoiceFamily([f.invoice], f.notes, [fms]), null); }
  const f = fixture();
  assert.equal(planLinkedInvoiceFamily([f.invoice], f.notes, [{ ...fms, date: '17/11/2025' }]), null);
  assert.equal(planLinkedInvoiceFamily([f.invoice], f.notes, [fms, { ...fms, id: 18239 }]), null);
});
test('derived references preserve immutable source and become inactive if its fingerprint changes', async () => {
  const { db, invoice } = fixture();
  const saved = await familyService.inferLinkedInvoiceReferences(db, invoice, actor);
  assert.equal(saved.jobReference, ''); assert.equal(saved.serialReference, '');
  assert.equal(effectiveDispatchSource(saved).jobReference, '1587');
  assert.equal(effectiveDispatchSource({ ...saved, sourceFingerprint: 'new-source' }).jobReference, '');
  await familyService.assertLinkedInvoiceReferencesCurrent(db, saved);
  db.state.dispatch_lines[1].sourceFingerprint = 'new-dn';
  await assert.rejects(familyService.assertLinkedInvoiceReferencesCurrent(db, saved), /evidence changed/);
});
test('a corrected DN quantity invalidates inferred family evidence even when raw source fingerprints are unchanged', async () => {
  const { db, invoice } = fixture();
  const saved = await familyService.inferLinkedInvoiceReferences(db, invoice, actor);
  db.state.dispatch_lines[1].overrides = { values: { quantity: 30 } };
  await assert.rejects(familyService.assertLinkedInvoiceReferencesCurrent(db, saved), /evidence changed/);
});
test('received queue recovers both physical DNs and automatically counts 25070 once, with invoice value once', async () => {
  const { db } = fixture();
  let run = await queue.startReceivedPush(db, actor);
  assert.equal(db.state.dispatch_push_runs[0].queue.filter(row => /delivery/i.test(row.voucherTypeName)).length, 2);
  for (let i = 0; i < 3 && run.status === 'RUNNING'; i++) run = await queue.stepReceivedPush(db, run.runId);
  assert.ok(db.state.dispatch_lines.every(row => row.processingState === 'POSTED'), JSON.stringify(db.state.dispatch_lines.map(row => ({ voucher: row.voucherNumber, state: row.processingState, flags: row.flags, error: row.lastTechnicalError }))));
  assert.equal(writes.length, 4);
  assert.deepEqual(ledger.map(tx => Number(tx.effectiveQty)), [29, 25041]);
  const bill = ledger.find(tx => tx.invoiceNo === '2561/2026-27');
  assert.equal(bill.dispatchType, 'Invoice'); assert.equal(ledger.length, 2);
  assert.ok(ledger.every(tx => tx.invoiceNo === '2561/2026-27'));
  assert.equal(ledger.reduce((sum, tx) => sum + Number(tx.effectiveQty), 0), 25070);
  assert.equal(ledger.reduce((sum, tx) => sum + Number(tx.jobValue || 0), 0), 131617.5);
  const invoice = db.state.dispatch_lines[0];
  await processing.postDispatchLine(db, invoice._id, { actor, expectedVersion: invoice.version, manualPost: true });
  assert.equal(writes.length, 4, 'a repeated approval must not resend any member');
});
test('manual bill approval cannot bypass unposted delivery notes or count the invoice as another physical dispatch', async () => {
  const { db, invoice } = fixture();
  await assert.rejects(processing.submitManualDispatchLine(db, invoice._id, { version: invoice.version, corrections: {} }, actor), /Delivery note|allocation|JOB and S.No/);
  assert.equal(writes.length, 0);
});
test('manual approvals of both DNs followed by the bill retain 25070 physical quantity and one billing value', async () => {
  const { db, invoice, notes } = fixture();
  for (const note of notes) {
    const saved = await processing.submitManualDispatchLine(db, note._id, { version: note.version,
      corrections: { values: { jobCardNo: '1587', serialReference: '3036' } } }, actor);
    assert.equal(saved.processingState, 'POSTED', saved.lastTechnicalError);
  }
  const corrections = { values: { jobCardNo: '1587', serialReference: '3036' } };
  const summary = await processing.previewManualDispatchLine(db, invoice._id, { version: invoice.version, corrections }, actor);
  const result = await processing.submitManualDispatchLine(db, invoice._id, { version: invoice.version, corrections, summaryToken: summary.token }, actor);
  assert.equal(result.processingState, 'POSTED', JSON.stringify(result.flags));
  assert.equal(ledger.reduce((sum, tx) => sum + Number(tx.effectiveQty), 0), 25070);
  assert.equal(ledger.reduce((sum, tx) => sum + Number(tx.jobValue || 0), 0), 131617.5);
  assert.equal(writes.length, 4);
});
test('manual approval cannot erase printed DN references and create a second physical invoice dispatch', async () => {
  const { db, invoice } = fixture();
  await assert.rejects(processing.submitManualDispatchLine(db, invoice._id, { version: invoice.version,
    corrections: { values: { quantity: '25070', jobCardNo: '1587', serialReference: '3036', linkedDnNos: '' } } }, actor), /references.*delivery|delivery.*references/i);
  assert.equal(writes.length, 0);
});
test('a cleared printed DN link is shown as a correctable review issue, with no stale physical proposal', async () => {
  const { db, invoice } = fixture();
  invoice.overrides = { values: { jobCardNo: '1587', serialReference: '3036', linkedDnNos: '' } };
  const result = await processing.evaluateDispatchLine(db, invoice._id, { actor, autoPost: false });
  assert.equal(result.processingState, 'REVIEW_REQUIRED');
  assert.equal(result.flags[0].code, 'linked_dn_references_cleared');
  assert.deepEqual(result.proposedPayloads, []);
  assert.equal(writes.length, 0);
});
test('the final writer rejects stale physical invoice payloads even if reference clearing bypasses the paired path', async () => {
  for (const clear of [false, true]) {
    const { db, invoice } = fixture();
    invoice.processingState = 'READY_TO_POST';
    if (clear) invoice.overrides = { values: { linkedDnNos: '' } };
    invoice.proposedPayloads = [{ challanNo: invoice.challanNo, invoiceNo: invoice.voucherNumber, dispatchOrderId: 1,
      jobCardNo: 1587, itemName, partyName, dispatchType: 'Invoice', dispatchQty: '25070', effectiveQty: '25070' }];
    await assert.rejects(processing.postDispatchVoucher(db, invoice.companyKey, invoice.voucherGuid, { actor, manualPost: true }), /zero physical|references delivery/);
    assert.equal(writes.length, 0);
    assert.equal(db.state.dispatch_documents[0].writeLock, undefined);
  }
});
test('a manually added multi-DN link accepts form string quantities through the verified billing path', async () => {
  const { db, invoice, notes } = fixture();
  for (const note of notes) await processing.submitManualDispatchLine(db, note._id, { version: note.version,
    corrections: { values: { jobCardNo: '1587', serialReference: '3036' } } }, actor);
  const references = invoice.linkedDnNos;
  invoice.linkedDnNos = ''; delete invoice.invoiceBilling;
  const corrections = { values: { quantity: '25070', jobCardNo: '1587', serialReference: '3036', linkedDnNos: references } };
  const summary = await processing.previewManualDispatchLine(db, invoice._id, { version: invoice.version, corrections }, actor);
  const saved = await processing.submitManualDispatchLine(db, invoice._id, { version: invoice.version, corrections, summaryToken: summary.token }, actor);
  assert.equal(saved.processingState, 'POSTED');
  assert.equal(ledger.reduce((sum, tx) => sum + Number(tx.effectiveQty), 0), 25070);
});
test('an uncertain bill write is verified without resending the bill or its physical quantities', async () => {
  const { db } = fixture();
  let run = await queue.startReceivedPush(db, actor);
  run = await queue.stepReceivedPush(db, run.runId);
  run = await queue.stepReceivedPush(db, run.runId);
  uncertainInvoice = true;
  await queue.stepReceivedPush(db, run.runId);
  let invoice = db.state.dispatch_lines[0];
  assert.equal(invoice.processingState, 'VERIFICATION_REQUIRED');
  await processing.submitManualDispatchLine(db, invoice._id, { version: invoice.version }, actor);
  assert.equal(writes.length, 4);
  uncertainInvoice = false;
  invoice = await processing.verifyDispatchLine(db, invoice._id, { actor });
  assert.equal(invoice.processingState, 'POSTED');
  assert.equal(writes.length, 4);
  assert.equal(ledger.reduce((sum, tx) => sum + Number(tx.effectiveQty), 0), 25070);
});
test('a zero-quantity ERP placeholder created after the first DN cannot hide the verified family FMS capacity', async () => {
  const { db } = fixture(); placeholderOrders = true;
  let run = await queue.startReceivedPush(db, actor);
  for (let i = 0; i < 3 && run.status === 'RUNNING'; i++) run = await queue.stepReceivedPush(db, run.runId);
  assert.ok(db.state.dispatch_lines.every(row => row.processingState === 'POSTED'), JSON.stringify(db.state.dispatch_lines.map(row => row.flags)));
  assert.equal(ledger.reduce((sum, tx) => sum + Number(tx.effectiveQty), 0), 25070);
  assert.equal(ledger.reduce((sum, tx) => sum + Number(tx.jobValue || 0), 0), 131617.5);
  assert.ok(writes.flat().every(payload => !payload.isAdhoc), 'a placeholder must not grant excess quantity permission');
});
test('family evidence cannot bypass positive/conflicting or unavailable ERP order quantities', () => {
  const { invoice, notes } = fixture();
  const match = { ...planLinkedInvoiceFamily([invoice], notes, [fms]), sourceFingerprint: invoice.sourceFingerprint };
  const source = effectiveDispatchSource({ ...invoice, linkedInvoiceMatch: match });
  const order = { id: 2125, jobCardNo: 1587, jobCardId: 1688, itemName, partyName, orderQty: '0' };
  assert.ok(fmsDispatchAllocation(source, [fms], [order]));
  for (const orderQty of ['1000', null, '', '-1']) assert.equal(fmsDispatchAllocation(source, [fms], [{ ...order, orderQty }]), null);
});

test('the final invoice writer patches exact DN transaction IDs without adding physical quantity or status', async () => {
  const { db } = fixture();
  let run = await queue.startReceivedPush(db, actor);
  for (let i = 0; i < 3 && run.status === 'RUNNING'; i++) run = await queue.stepReceivedPush(db, run.runId);
  const patches = writes.flat().filter(payload => payload.invoiceNo === '2561/2026-27');
  assert.equal(patches.length, 2);
  assert.deepEqual(patches.map(patch => patch.id), ledger.map(tx => tx.id));
  for (const patch of patches) {
    assert.equal(patch.dispatchQty, undefined);
    assert.equal(patch.effectiveQty, undefined);
    assert.equal(patch.challanStatus, undefined);
  }
});
test('even with a zero-order placeholder, earlier physical quantity prevents an excess family dispatch', async () => {
  const { db } = fixture(); placeholderOrders = true;
  ledger.push({ id: 9, jobCardId: 1688, jobCardNo: 1587, itemName, partyName, dispatchQty: '1', effectiveQty: '1',
    challanNo: 'earlier', dnNo: 'OTHER-DN', dispatchType: 'Delivery Note', dispatchDate: '2026-11-16' });
  let run = await queue.startReceivedPush(db, actor);
  for (let i = 0; i < 3 && run.status === 'RUNNING'; i++) run = await queue.stepReceivedPush(db, run.runId);
  assert.equal(writes.length, 1, 'only the 29-piece DN fits; the second DN and bill must remain held');
  assert.notEqual(db.state.dispatch_lines[0].processingState, 'POSTED');
  assert.notEqual(db.state.dispatch_lines[2].processingState, 'POSTED');
  assert.equal(ledger.reduce((sum, tx) => sum + Number(tx.effectiveQty), 0), 30);
});
