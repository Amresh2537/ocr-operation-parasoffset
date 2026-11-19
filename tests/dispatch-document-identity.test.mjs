import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchDocumentIdentity } from '../src/lib/dispatch-document-identity.mjs';
import { evaluateDispatchRules } from '../src/lib/dispatch-rules.mjs';
import { dispatchSourceIssues } from '../src/lib/dispatch-posting-status.mjs';
const source = { voucherTypeName: 'GST SALE', voucherNumber: '2046/2026-27', invoiceNo: '2046/2026-27', challanNo: '',
  voucherDate: '2026-10-01', partyName: 'Buyer', itemName: 'Book ABC', description: 'Book ABC', quantity: 10, quantityRole: 'physical_item', jobReference: '29' };
test('invoice without a physical challan supplies ERP document identity without inventing a DN', () => {
  assert.deepEqual(dispatchSourceIssues(source), []);
  const order = { id: 1, jobCardNo: 29, itemName: 'Book ABC', partyName: 'Buyer', orderQty: '100', pendingQty: '100' };
  const result = evaluateDispatchRules({ source, orders: [order] });
  assert.equal(result.outcome, 'READY_TO_POST');
  assert.equal(result.payloads[0].invoiceNo, '2046/2026-27');
  assert.equal(result.payloads[0].dnNo, '');
  assert.equal(result.payloads[0].challanNo, '2046/2026-27');
  assert.ok(!result.flags.some(flag => flag.code === 'missing_chalan'));
  assert.ok(evaluateDispatchRules({ source: { ...source, invoiceNo: '', voucherNumber: '' }, orders: [order] }).flags.some(f => f.code === 'missing_document_number'));
});
test('POPL identifies a delivery note while the ERP transaction key may be its separate printed dispatch number', () => {
  const identity = dispatchDocumentIdentity({ voucherTypeName: 'Delivery Challan', voucherNumber: 'POPL/123/26-27', challanNo: 'POPL/123/26-27', invoiceContext: { dispatchDocumentNumber: '1340' } });
  assert.equal(identity.dnNo, 'POPL/123/26-27');
  assert.equal(identity.invoiceNo, '');
  assert.equal(identity.transactionKey, '1340');
  assert.equal(dispatchDocumentIdentity({ ...source, challanNo: '', dispatchDocumentNumber: '1340' }).transactionKey, '1340');
});

test('existing ERP deliveries carrying an invoice number cannot be counted as a new physical invoice', () => {
  const order = { id: 1, jobCardNo: 29, itemName: 'Book ABC', partyName: 'Buyer', orderQty: '100', pendingQty: '90' };
  const result = evaluateDispatchRules({ source, orders: [order], transactions: [{ id: 1, invoiceNo: source.invoiceNo, dispatchType: 'Delivery Note', dnNo: 'POPL/1/26-27', challanNo: '1340', dispatchQty: '10' }] });
  assert.equal(result.outcome, 'REVIEW_REQUIRED');
  assert.ok(result.flags.some(f => f.code === 'invoice_delivery_link_required'));
});
