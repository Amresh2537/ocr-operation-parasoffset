import test from 'node:test';
import assert from 'node:assert/strict';
import { memorySaveDb, cloneDocument } from './helpers/memory-save-db.mjs';
import { storeSheetBundle } from '../src/lib/tally-sheet-store.mjs';
import { SHEET_TABLES, sheetBundle } from '../src/lib/tally-sheet-sync.mjs';
import { dispatchSourceIssues } from '../src/lib/dispatch-posting-status.mjs';

function input() {
  const key = JSON.stringify(['company-1','voucher-1']), hash = 'a'.repeat(64);
  const voucher = Object.fromEntries(SHEET_TABLES.Vouchers.map(field => [field, '']));
  Object.assign(voucher, { Key: key, Company: 'PARAS', CompanyGUID: 'company-1', VoucherGUID: 'voucher-1', ALTERID: '10', Type: 'GST SALE', Number: '1/26', Date: '20261023', Party: 'Party', SHA256: hash, ItemAmountSum: '100' });
  const item = Object.fromEntries(SHEET_TABLES.Items.map(field => [field, '']));
  Object.assign(item, { Key: key, VoucherNumber: '1/26', Line: '1', Item: 'BOX', Description: 'Printed box', ActualQty: '10 Nos', BilledQty: '10 Nos', Amount: '100', Rate: '10/Nos' });
  return { ...sheetBundle(key, { Vouchers: [voucher], Items: [item], Ledgers: [], Batches: [], Orders: [] },
    { Key: key, SHA256: hash, ALTERID: '10', CompletedAt: '2026-11-21T00:00:00Z' }), spreadsheetId: 'test-sheet', readAt: '2026-11-21T00:00:01Z' };
}
function harness(bundle, { posted = false, conflict = false, failReceipt = false } = {}) {
  const row = { _id: 'row', companyKey: 'paras', voucherGuid: 'excel:old', lineIdentity: 'excel-item-1', sourceLineIndex: 0,
    voucherNumber: bundle.voucher.Number, voucherDate: bundle.voucherDate, voucherTypeName: bundle.voucher.Type, partyName: bundle.voucher.Party,
    sourcePresent: true, version: 1, ...bundle.lines[0].fields, processingState: posted ? 'POSTED' : 'REVIEW_REQUIRED',
    ...(posted ? { erpTransactionId: 'ERP-123', attemptId: 'accepted-attempt' } : {}), ...(conflict ? { quantity: 9 } : {}) };
  const state = { dispatch_documents: [{ _id: 'doc', companyKey: 'paras', voucherGuid: 'excel:old', voucherTypeName: 'GST SALE', voucherNumber: '1/26', voucherDate: '2026-10-23', lines: [{ lineIdentity: 'excel-item-1', ...row }] }], dispatch_lines: [row] };
  const memory = memorySaveDb(state);
  const db = { databaseName: 'parasoffset', state, collection(name) {
    const collection = memory.collection(name);
    return { ...collection, async updateOne(filter, update, options) {
      if (failReceipt && name === 'tally_sheet_sync_state') throw Error('Simulated receipt failure');
      if (update.$setOnInsert) {
        const exists = await collection.findOne(filter);
        const { $setOnInsert, ...rest } = update;
        update = { ...rest, $set: { ...(!exists ? $setOnInsert : {}), ...rest.$set } };
      }
      return collection.updateOne(filter, update, options);
    } };
  } };
  const client = { startSession: () => ({ endSession: async () => {}, withTransaction: async action => {
    const before = cloneDocument(state);
    try { await action(); } catch (error) { for (const key of Object.keys(state)) delete state[key]; Object.assign(state, before); throw error; }
  } }) };
  return { client, db, state };
}
test('source import retains legacy identities and a repeated accepted version performs no extra writes', async () => {
  const bundle = input(), h = harness(bundle);
  const result = await storeSheetBundle(h.client, h.db, bundle);
  assert.equal(result.status, 'MATCHED');
  assert.equal(h.state.dispatch_documents[0].voucherGuid, 'excel:old');
  assert.equal(h.state.dispatch_lines[0].lineIdentity, 'excel-item-1');
  assert.equal(h.state.tally_sheet_sync_state.length, 1);
  assert.equal(h.state.tally_sheet_sources.length, 1);
  assert.equal(h.state.tally_sheet_sync_audit[0].erpWrites, 0);
  assert.equal((await storeSheetBundle(h.client, h.db, bundle)).status, 'UNCHANGED');
  assert.equal(h.state.tally_sheet_sync_audit.length, 1);
});
test('posted quantities and ERP references survive baseline source conflicts', async () => {
  const bundle = input(), h = harness(bundle, { posted: true, conflict: true });
  await storeSheetBundle(h.client, h.db, bundle);
  const row = h.state.dispatch_lines[0];
  assert.equal(row.quantity, 9); assert.equal(row.erpTransactionId, 'ERP-123');
  assert.equal(row.attemptId, 'accepted-attempt'); assert.equal(row.processingState, 'POSTED');
  assert.equal(row.tallySheetPendingReconciliation, true);
});
test('an item count change fences stale ready rows without deleting or remapping them', async () => {
  const bundle = input(), h = harness(bundle);
  h.state.dispatch_lines[0].processingState = 'READY_TO_POST';
  bundle.lines = [];
  const result = await storeSheetBundle(h.client, h.db, bundle);
  assert.equal(result.status, 'ITEM_REVIEW');
  assert.equal(h.state.dispatch_lines[0].processingState, 'REVIEW_REQUIRED');
  assert.equal(h.state.dispatch_lines[0].quantity, 10);
  assert.equal(h.state.dispatch_lines[0].reviewHold.manualApprovalRequired, false);
  assert.equal(h.state.dispatch_documents[0].reviewHold.manualApprovalRequired, false);
});

for (const conflict of ['items', 'identity']) test(`Sheet ${conflict} reconciliation cannot reopen a force-closed entry`, async () => {
  const bundle = input(), h = harness(bundle);
  const row = h.state.dispatch_lines[0];
  row.processingState = 'FORCE_CLOSED';
  row.forceClosure = { comment: 'Submitted against DN 123.', by: { userId: 'reviewer' }, at: new Date() };
  const before = cloneDocument(row);
  if (conflict === 'items') bundle.lines = [];
  else h.state.dispatch_documents[0].voucherDate = '2026-10-22';
  const result = await storeSheetBundle(h.client, h.db, bundle);
  assert.equal(result.status, conflict === 'items' ? 'ITEM_REVIEW' : 'IDENTITY_REVIEW');
  assert.equal(row.processingState, 'FORCE_CLOSED');
  assert.equal(row.version, before.version);
  assert.deepEqual(row.forceClosure, before.forceClosure);
  assert.equal(row.tallySheetPendingReconciliation, true);
});
test('a failed transaction cannot leave imported source or an acknowledged version behind', async () => {
  const bundle = input(), h = harness(bundle, { failReceipt: true });
  await assert.rejects(storeSheetBundle(h.client, h.db, bundle), /receipt failure/);
  assert.equal(h.state.tally_sheet_sources, undefined);
  assert.equal(h.state.tally_sheet_sync_state, undefined);
  assert.equal(h.state.dispatch_documents[0].tallySheet, undefined);
});
test('existing write locks defer without storing source or accepting the checkpoint', async () => {
  const bundle = input(), h = harness(bundle);
  h.state.dispatch_documents[0].writeLock = { expiresAt: new Date(Date.now() + 60000) };
  assert.equal((await storeSheetBundle(h.client, h.db, bundle)).status, 'BUSY');
  assert.equal((h.state.tally_sheet_sources || []).length, 0);
  assert.equal((h.state.tally_sheet_sync_state || []).length, 0);
});

test('programmatic Sheet imports queue clean data without a source approval gate and map the dispatch document number', async () => {
  const bundle = input(), h = harness(bundle);
  h.state.dispatch_documents = []; h.state.dispatch_lines = [];
  bundle.voucher.DispatchDocNo = '1971';
  bundle.lines[0].fields.dispatchDocumentNumber = '1971';
  bundle.lines[0].fields.challanNo = '1971';
  const result = await storeSheetBundle(h.client, h.db, bundle);
  assert.equal(result.status, 'NEW');
  const row = h.state.dispatch_lines[0];
  assert.equal(row.processingState, 'UNPROCESSED');
  assert.equal(row.reviewHold, undefined);
  assert.equal(row.challanNo, '1971');
  assert.equal(row.invoiceContext.dispatchDocumentNumber, '1971');
  assert.deepEqual(row.flags, []);
  assert.deepEqual(dispatchSourceIssues(row), []);
  assert.equal(h.state.dispatch_documents[0].reviewHold, undefined);
  assert.equal(h.state.tally_sheet_sync_audit[0].erpWrites, 0);
});

test('clean existing data loses an obsolete Sheet approval hold while retaining IDs, original quantity and import mode', async () => {
  const bundle = input(), h = harness(bundle);
  const row = h.state.dispatch_lines[0];
  row.reviewHold = { importId: 'old-sheet-import', manualApprovalRequired: true };
  row.flags = [{ code: 'tally_sheet_review', severity: 'block', reason: 'New Sheet source awaits matching and source review.' }];
  await storeSheetBundle(h.client, h.db, bundle);
  assert.equal(row.reviewHold, undefined);
  assert.equal(row.retiredSourceReview.hold.importId, 'old-sheet-import');
  assert.equal(row.processingState, 'UNPROCESSED');
  assert.equal(row.lineIdentity, 'excel-item-1');
  assert.equal(row.quantity, 10);
  assert.equal(row.reportOnly, true);
  assert.deepEqual(row.flags, []);
});

test('a verified source revision stages an amendment on the same recorded row and keeps its accepted baseline', async () => {
  const bundle = input(), h = harness(bundle, { posted: true });
  await storeSheetBundle(h.client, h.db, bundle);
  const row = h.state.dispatch_lines[0];
  assert.equal(row.processingState, 'POSTED');
  assert.equal(row.version, 1);
  const next = structuredClone(bundle);
  next.state = { ...next.state, SHA256: 'b'.repeat(64), ALTERID: '11' };
  next.lines[0].fields.quantity = 12;
  await storeSheetBundle(h.client, h.db, next);
  assert.equal(row.quantity, 12);
  assert.equal(row.processingState, 'SOURCE_CHANGED_AFTER_POST');
  assert.equal(row.sourceBeforeChange.quantity, 10);
  assert.equal(row.sourceBeforeChange.voucherNumber, '1/26');
  assert.equal(row.sourceOriginal.quantity, 12);
  assert.equal(row.erpTransactionId, 'ERP-123');
  assert.equal(row.attemptId, 'accepted-attempt');
  assert.equal(row.lineIdentity, 'excel-item-1');
  assert.equal(row.version, 2);
  assert.equal(row.reviewHold, undefined);
  assert.ok(row.flags.some(flag => flag.code === 'source_changed_after_post'));
  assert.ok(h.state.tally_sheet_sync_audit.every(audit => audit.erpWrites === 0));
});

test('an uncertain ERP attempt is never overwritten by a later Sheet revision', async () => {
  const bundle = input(), h = harness(bundle, { posted: true });
  await storeSheetBundle(h.client, h.db, bundle);
  const row = h.state.dispatch_lines[0];
  row.processingState = 'VERIFICATION_REQUIRED';
  const next = structuredClone(bundle);
  next.state = { ...next.state, SHA256: 'c'.repeat(64), ALTERID: '11' };
  next.lines[0].fields.quantity = 12;
  await storeSheetBundle(h.client, h.db, next);
  assert.equal(row.quantity, 10);
  assert.equal(row.processingState, 'VERIFICATION_REQUIRED');
  assert.equal(row.attemptId, 'accepted-attempt');
  assert.equal(row.erpTransactionId, 'ERP-123');
  assert.equal(row.tallySheetPendingReconciliation, true);
});

test('real allocation and identity conflicts still block recheck after removing blanket approval gates', async () => {
  const bundle = input(), h = harness(bundle);
  bundle.lines[0].references.allocationRequired = true;
  await storeSheetBundle(h.client, h.db, bundle);
  assert.ok(dispatchSourceIssues(h.state.dispatch_lines[0]).some(issue => issue.code === 'source_allocation_missing'));
  h.state.dispatch_lines[0].tallySheetPendingReconciliation = true;
  h.state.dispatch_lines[0].tallySheetEvidence.reason = 'Two voucher identities conflict.';
  assert.ok(dispatchSourceIssues(h.state.dispatch_lines[0]).some(issue => issue.code === 'source_identity_conflict'));
});

test('physical optional-accounting DNs remain importable while optional invoices stay excluded', async () => {
  for (const type of ['Delivery Challan', 'GST SALE']) {
    const bundle = input(), h = harness(bundle);
    h.state.dispatch_documents = []; h.state.dispatch_lines = [];
    bundle.voucher.Type = type; bundle.isOptional = true;
    await storeSheetBundle(h.client, h.db, bundle);
    assert.equal(h.state.dispatch_lines[0].processingState, type === 'Delivery Challan' ? 'UNPROCESSED' : 'SOURCE_OPTIONAL');
    assert.equal(h.state.dispatch_documents[0].documentState, type === 'Delivery Challan' ? 'RECEIVED' : 'SOURCE_OPTIONAL');
  }
});
