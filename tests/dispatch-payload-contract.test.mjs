import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchWirePayload, dispatchPostingProvenance, signedDispatchPayload, dispatchAuditActorLabel } from '../src/lib/dispatch-payload-contract.mjs';
import { evaluateDispatchRules, transactionMatchesPayload } from '../src/lib/dispatch-rules.mjs';

const source = { companyKey: 'paras', voucherGuid: 'guid2656', voucherNumber: '2656/2026-27', voucherTypeName: 'GST SALE',
  voucherDate: '2026-11-24', partyName: 'KRIGLER', jobReference: '833', serialReference: '1807', itemName: 'PRINTED BOX',
  description: 'HONEY OUD INTENSE\nS.No 1807 JOB 833', challanNo: '2030', quantity: 1080, rate: 48, amount: 51840 };
const order = { id: 1600, jobCardNo: 833, jobCardId: 886, partyName: 'KRIGLER', itemName: 'HONEY OUD INTENSE', orderQty: '30000', pendingQty: '30000' };
const fms = { id: 1, jobNo: 833, jobCardId: 886, serialNumber: 1807, itemName: order.itemName, partyName: order.partyName, qty: '30000', date: '01/11/2026' };

test('video invoice 2656 sends its 51840 printed value and 1080 quantities, while order master quantity stays off the wire', () => {
  const result = evaluateDispatchRules({ source, orders: [order], jobEntries: [fms] });
  assert.equal(result.outcome, 'READY_TO_POST');
  const internal = result.payloads[0], wire = dispatchWirePayload(internal);
  assert.equal(internal.orderQty, '30000', 'Capacity evidence is retained internally');
  assert.equal(wire.dispatchQty, '1080');
  assert.equal(wire.effectiveQty, '1080');
  assert.equal(wire.jobValue, '51840.00');
  assert.equal(wire.rate, '48');
  assert.equal(wire.orderQty, undefined);
  assert.equal(wire.challanStatus, undefined, 'Mapping/receipt status is not fabricated');
  assert.equal(wire.challanNo, '2030');
  assert.equal(transactionMatchesPayload({ ...wire, jobValue: '0' }, wire, { strictDocument: true }), false);
  assert.equal(transactionMatchesPayload({ ...wire, effectiveQty: '0' }, wire, { strictDocument: false }), false);
  assert.equal(transactionMatchesPayload({ ...wire, rate: '0' }, wire, { strictDocument: true }), false);
  assert.equal(transactionMatchesPayload(wire, wire, { strictDocument: true }), true);
});

test('invoice splits allocate the printed total once; genuine zero invoices remain distinguishable from omitted values', () => {
  const splitSource = { ...source, quantity: 3, amount: '100', serialReference: '', rate: '33.33' };
  const result = evaluateDispatchRules({ source: splitSource, orders: [order, { ...order, id: 1601 }],
    overrides: { quantitySplits: [{ orderId: 1600, quantity: 1 }, { orderId: 1601, quantity: 2 }] } });
  assert.deepEqual(result.payloads.map(payload => payload.jobValue), ['33.33', '66.67']);
  const zero = evaluateDispatchRules({ source: { ...source, rate: 0, amount: 0 }, orders: [order], jobEntries: [fms] }).payloads[0];
  assert.equal(zero.rate, '0');
  assert.equal(zero.jobValue, '0.00');
  assert.equal(transactionMatchesPayload({ ...zero, jobValue: null }, zero), false);
});

test('physical zero/invalid quantities are blocked and invoice-only billing adds zero effective quantity', () => {
  for (const dispatchQty of ['0', '-1', '', null, undefined, 'NaN', Infinity])
    assert.throws(() => dispatchWirePayload({ challanNo: '2030', dispatchQty }), /greater than zero/);
  for (const effectiveQty of ['0', '1', null, '', 'NaN'])
    assert.throws(() => dispatchWirePayload({ challanNo: '2030', dispatchQty: '1080', effectiveQty }), /effective quantity/);
  assert.equal(dispatchWirePayload({ challanNo: '2030', dispatchQty: '1080' }).effectiveQty, '1080');
  const billing = dispatchWirePayload({ challanNo: 'INV2656', dispatchType: 'Only for Invoice', dispatchQty: '1080', effectiveQty: '0' });
  assert.equal(billing.effectiveQty, '0');
  assert.throws(() => dispatchWirePayload({ ...billing, effectiveQty: '1080' }), /invoice-only/);
  assert.throws(() => dispatchWirePayload({ challanNo: '0', dispatchQty: '1080' }), /identity/);
});

test('DN values stay absent while trustworthy actor and attempt trace are included on new requests', () => {
  const provenance = dispatchPostingProvenance({ ...source, _id: 'line' }, { type: 'user', userId: 'reviewer-id', displayName: 'Reviewer A' },
    'attempt123', new Date('2026-11-30T08:00:00Z'));
  const payload = signedDispatchPayload({ challanNo: '2030', dispatchQty: '1080', effectiveQty: '1080', dispatchType: 'Delivery Note', invoiceNo: '',
    rate: '48', jobValue: '51840', orderQty: '30000', createdBy: 'Document-provided identity', remarks: 'Original source reference' }, provenance);
  assert.equal(payload.createdBy, 'OCR manual | Reviewer A');
  assert.match(payload.remarks, /attempt=attempt123/);
  assert.equal(payload.rate, undefined);
  assert.equal(payload.jobValue, undefined);
  assert.equal(payload.orderQty, undefined);
  assert.equal(dispatchAuditActorLabel({ postingProvenance: provenance }), payload.createdBy);
  assert.equal(dispatchAuditActorLabel({ actor: { type: 'automatic-ai-review', userId: 'owner' } }), 'Claude fallback | owner');
  assert.equal(dispatchAuditActorLabel({}), 'Not recorded');
});

test('optional DN transaction IDs survive invoice wire serialization without changing legacy requests or status', () => {
  const original = { challanNo: 'INV1921', dispatchType: 'Only for Invoice', dispatchQty: '100', effectiveQty: '0',
    invoiceNo: '1921/2026-27', linkedDnNos: 'DN-123,DN-124' };
  assert.equal(Object.hasOwn(dispatchWirePayload(original), 'linkedDnIds'), false);
  const wire = dispatchWirePayload({ ...original, linkedDnIds: [456, 457], challanStatus: 'Pending' });
  assert.deepEqual(wire.linkedDnIds, [456, 457]);
  assert.equal(wire.linkedDnNos, original.linkedDnNos);
  assert.equal(wire.challanStatus, 'Pending');
  for (const linkedDnIds of [[], [456, 456], ['DN-123'], ['456'], [0], [-1], [1.5], null])
    assert.throws(() => dispatchWirePayload({ ...original, linkedDnIds }), /linkedDnIds/);
  assert.throws(() => dispatchWirePayload({ ...original, linkedDnIds: [456], invoiceNo: '' }), /invoice number/);
  assert.throws(() => dispatchWirePayload({ ...original, linkedDnIds: [456], dispatchType: 'Invoice' }), /invoice-only/);
});
