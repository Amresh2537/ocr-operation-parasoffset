import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';

let ledger;
const { verifyLinkedNotes } = await applicationModule('src/lib/dispatch-linked-notes.js', {
  listDispatchTransactions: async ({ challanNo }) => ledger.filter(row => row.challanNo === challanNo),
}, new Set(['src/lib/dispatch-erp-client.js']));
function setup() {
  const payload = { id: 10, challanNo: 'C1', dnNo: 'DN1', invoiceNo: '', jobCardNo: 90, itemName: 'Science Book', dispatchQty: '100', dispatchDate: '2026-04-01', partyName: 'Client' };
  ledger = [{ ...payload }];
  return memorySaveDb({ dispatch_documents: [{ companyKey: 'paras', voucherGuid: 'note1', voucherNumber: 'DN1', challanNo: 'C1', voucherTypeName: 'Delivery Challan', documentState: 'RECEIVED' }],
    dispatch_lines: [{ companyKey: 'paras', voucherGuid: 'note1', sourcePresent: true, processingState: 'POSTED', proposedPayloads: [payload] }] });
}
const invoice = (quantity, linkedDnNos) => ({ companyKey: 'paras', linkedDnNos, proposedPayloads: [{ jobCardNo: 90, itemName: 'Science Book', dispatchQty: String(quantity) }] });

test('voucher and challan aliases cannot count the same physical delivery twice', async () => {
  const db = setup();
  await assert.rejects(verifyLinkedNotes(db, [invoice(200, 'DN1 C1')]), /quantity does not match/);
  assert.equal((await verifyLinkedNotes(db, [invoice(100, 'DN1 C1')])).length, 1);
});
test('invoice siblings using different aliases of the same DN share one allocation group', async () => {
  const db = setup();
  assert.equal((await verifyLinkedNotes(db, [invoice(50, 'DN1'), invoice(50, 'C1')])).length, 1);
});
test('repeated source payloads cannot reuse one ERP transaction as multiple deliveries', async () => {
  const db = setup();
  db.state.dispatch_lines.push({ ...db.state.dispatch_lines[0] });
  await assert.rejects(verifyLinkedNotes(db, [invoice(200, 'DN1')]), /repeated ERP identity/);
});
test('a DN changed directly in ERP must be reverified before invoice allocation', async () => {
  const db = setup(); ledger[0].dispatchQty = '90';
  await assert.rejects(verifyLinkedNotes(db, [invoice(100, 'DN1')]), /ERP identity/);
});
test('ambiguous source identities cannot be resolved by taking the first DN', async () => {
  const db = setup(); db.state.dispatch_documents.push({ ...db.state.dispatch_documents[0], voucherGuid: 'another-note' });
  await assert.rejects(verifyLinkedNotes(db, [invoice(100, 'C1')]), /not identifiable/);
});
