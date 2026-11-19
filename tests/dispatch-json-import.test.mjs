import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDispatchJson, mergeDispatchJson, protectedJsonRow } from '../src/lib/dispatch-json-import.mjs';
const source = () => ({ schemaVersion: 1, companyName: 'PARAS', companyGuid: 'company', vouchers: [{ voucherGuid: 'company-1', alterId: 1,
  voucherTypeName: 'GST SALE', voucherNumber: 'INV/1', voucherDate: '2026-11-17', partyName: 'Buyer', isCancelled: false, isOptional: false,
  poNumber: 'PO1', dispatchDocumentNumber: '123', challanNo: null, linkedDnNos: [], sourceFields: { ItemAmountSum: '20', BuyerGSTIN: 'GST1' },
  lines: [{ lineId: 'company-1:line:1', itemName: 'BOOK', description: 'S.No 10 JOB-100', quantity: 10, unit: 'Nos', rate: 2, amount: 20,
    quantityRole: 'physical_item', jobReferences: ['100'], serialReferences: ['10'], lotReferences: [] }] }] });
test('schema-v1 JSON maps explicit references, preserves absent DN links and keeps dispatch document numbers separate', () => {
  const v = normalizeDispatchJson(source()).vouchers[0];
  assert.equal(v.normalizedLines[0].fields.jobReference, '100');
  assert.equal(v.normalizedLines[0].fields.challanNo, '');
  assert.equal(v.normalizedLines[0].fields.linkedDnNos, '');
  assert.equal(v.dispatchDocumentNumber, '123');
});
test('invalid identity, dates, numeric strings and nonreconciling source totals are rejected before database writes', () => {
  for (const change of [d => d.vouchers.push(d.vouchers[0]), d => { d.vouchers[0].voucherDate = '2026-02-30'; },
    d => { d.vouchers[0].lines[0].quantity = '10'; }, d => { d.vouchers[0].sourceFields.ItemAmountSum = '21'; }]) {
    const d = source(); change(d); assert.throws(() => normalizeDispatchJson(d));
  }
});
test('blank fills retain zero, equivalent Tally unit-bearing rates, existing values and full multi-reference evidence', () => {
  const d = source(); d.vouchers[0].lines[0].serialReferences.push('11');
  const v = normalizeDispatchJson(d).vouchers[0], incoming = v.normalizedLines[0];
  const row = { itemName: 'BOOK', partyName: 'Buyer', rate: '2.00/Nos', amount: 0, challanNo: 'CH-OLD' };
  const result = mergeDispatchJson(row, incoming, v);
  assert.equal(result.set.description, 'S.No 10 JOB-100');
  assert.equal(result.set.rate, undefined);
  assert.equal(result.set.amount, undefined);
  assert.equal(result.set.challanNo, undefined);
  assert.ok(result.conflicts.some(c => c.field === 'amount'));
  assert.equal(incoming.fields.serialReference, '');
  assert.equal(incoming.evidence.allocationRequired, true);
  assert.equal(protectedJsonRow({ processingState: 'POSTED' }), true);
});

test('detailed source activates a blank accounting summary but conflicting quantities stay held', () => {
  const v = normalizeDispatchJson(source()).vouchers[0], incoming = v.normalizedLines[0];
  const row = { itemName: '', quantity: null, quantityRole: 'accounting_only', partyName: 'Buyer' };
  assert.equal(mergeDispatchJson(row, incoming, v).set.quantityRole, 'physical_item');
  assert.equal(mergeDispatchJson({ ...row, quantity: 99 }, incoming, v).set.quantityRole, undefined);
  assert.equal(mergeDispatchJson({ ...row, quantityRole: 'charge_only' }, incoming, v).set.quantityRole, undefined);
  assert.equal(mergeDispatchJson(row, { ...incoming, quantityRole: 'accounting_only' }, v).set.quantityRole, undefined);
});
