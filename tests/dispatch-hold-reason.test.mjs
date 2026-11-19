import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchHoldReason } from '../src/lib/dispatch-hold-reason.mjs';
import { dispatchListQuery } from '../src/lib/dispatch-entry-list.mjs';

const complete = { voucherNumber: 'INV/1', voucherDate: '2026-10-01', partyName: 'Buyer', itemName: 'Printed books', quantity: 100, unit: 'Nos', challanNo: 'DN/1', processingState: 'REVIEW_REQUIRED' };
const erpFlag = { severity: 'block', code: 'qty_exceeds_pending', reason: 'Quantity 100 exceeds ERP pending quantity 25 on order 42.' };

test('ordinary Tally rows name all missing required fields before ERP holds', () => {
  const hold = dispatchHoldReason({ ...complete, quantity: 0, unit: ' ', challanNo: '', flags: [erpFlag] });
  assert.equal(hold.category, 'TALLY_MISSING');
  assert.deepEqual(hold.missingFields, ['Physical quantity', 'Unit', 'Challan']);
  assert.ok(hold.reasons.includes(erpFlag.reason), 'independent ERP conflicts remain visible');
});

test('complete source with an ERP conflict preserves the exact reason', () => {
  const hold = dispatchHoldReason({ ...complete, flags: [erpFlag] });
  assert.equal(hold.category, 'ERP_HELD');
  assert.deepEqual(hold.missingFields, []);
  assert.ok(hold.reasons.includes(erpFlag.reason));
  assert.equal(dispatchHoldReason({ ...complete, processingState: 'VERIFICATION_REQUIRED', lastTechnicalError: 'ERP readback timed out' }).category, 'ERP_HELD');
});

test('saved corrections and valid fallback units resolve missing fields; optional JOB/S.No do not block', () => {
  const row = { ...complete, unit: '', challanNo: '', invoiceContext: { physicalUnit: 'Nos' }, overrides: { values: { challanNo: 'corrected' } } };
  assert.deepEqual(dispatchHoldReason(row).missingFields, []);
  assert.equal(dispatchHoldReason(row).category, 'NONE');
  assert.equal(dispatchHoldReason({ ...row, flags: [{ severity: 'visibility', code: 'missing_job_reference_on_invoice' }] }).category, 'NONE');
});

test('JOB is reported as missing when matching failed without a usable reference', () => {
  const row = { ...complete, flags: [{ severity: 'block', code: 'missing_dispatch_order', reason: 'No unique ERP order.' }] };
  assert.equal(dispatchHoldReason(row).category, 'TALLY_MISSING');
  assert.ok(dispatchHoldReason(row).missingFields.includes('JOB / order reference (matching failed)'));
  assert.equal(dispatchHoldReason({ ...row, jobReference: '1371' }).category, 'ERP_HELD');
  assert.equal(dispatchHoldReason({ ...row, overrides: { values: { orderId: 42 } } }).category, 'ERP_HELD');
});

test('completed rows, rejected rows and charges never appear as held despite stale flags', () => {
  for (const processingState of ['POSTED', 'ALREADY_RECORDED', 'REJECTED', 'SOURCE_OPTIONAL']) {
    assert.equal(dispatchHoldReason({ ...complete, processingState, quantity: null, flags: [erpFlag] }).category, 'NONE');
  }
  assert.equal(dispatchHoldReason({ quantityRole: 'charge_only', flags: [erpFlag] }).category, 'NONE');
});

test('source allocation/review does not claim ERP rejected an otherwise complete entry', () => {
  const hold = dispatchHoldReason({ ...complete, reviewHold: { importId: '1' }, flags: [{ severity: 'block', code: 'source_allocation_missing', reason: 'Allocate BOX and TRAY quantities.' }] });
  assert.equal(hold.category, 'SOURCE_REVIEW');
  assert.ok(hold.reasons.includes('Allocate BOX and TRAY quantities.'));
  const accounting = dispatchHoldReason({ ...complete, quantityRole: 'accounting_only' });
  assert.deepEqual(accounting.missingFields, ['Product description', 'Physical quantity']);
});

test('hold filters are applied on the server with other filters before pagination', () => {
  for (const hold of ['TALLY_MISSING', 'ERP_HELD']) {
    const query = dispatchListQuery(new URLSearchParams({ hold, view: 'review', client: 'Buyer', page: '3' }));
    assert.ok(query.filter.$and.some(clause => clause.$expr));
    assert.ok(query.filter.$and.some(clause => clause.partyName));
    assert.ok(query.filter.$and.some(clause => clause.processingState));
    assert.equal(query.page, 3);
  }
  assert.throws(() => dispatchListQuery(new URLSearchParams('hold=unknown')), error => error.status === 400);
});
