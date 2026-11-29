import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchSourceView, sourceNumber, sourceQuantity } from '../src/lib/dispatch-source-view.mjs';
import { dispatchActionResult } from '../src/lib/dispatch-action-result.mjs';

test('IQRA source distinguishes received challan and quantity from absent JOB/S.No without treating optional blanks as blockers', () => {
  const source = { voucherNumber: 'POPL/1441/26-27', challanNo: '', selectedLineIndex: 0,
    lines: [{ description: 'PUMA 7BX30 + 15BX24', quantity: 570, quantityText: '570.0000 pcs', unit: 'pcs', challanNo: '2101' }] };
  const view = dispatchSourceView(source);
  assert.equal(view.quantity, '570 pcs');
  assert.deepEqual(view.received, [{ label: 'Challan', value: '2101' }]);
  assert.deepEqual(view.missing, ['JOB', 'S.No.']);
  assert.deepEqual(view.optionalMissing, ['PO', 'LOT', 'Reference']);
  assert.equal(source.lines[0].quantityText, '570.0000 pcs', 'Formatting never rewrites original evidence');
});

test('source references follow the selected identity and never borrow from another item', () => {
  const lines = [{ lineIdentity: 'a', challanNo: '2101', jobReference: '900' }, { lineIdentity: 'b', challanNo: '2102' }];
  const view = dispatchSourceView({ lines, selectedLineIdentity: 'b', selectedLineIndex: 0 });
  assert.equal(view.item, lines[1]);
  assert.deepEqual(view.received, [{ label: 'Challan', value: '2102' }]);
  assert.deepEqual(view.missing, ['JOB', 'S.No.']);
  assert.equal(dispatchSourceView({ lines, selectedLineIndex: 9 }).item, null);
});

test('source presentation retains zero values, fractional quantities and source units', () => {
  assert.equal(sourceNumber(0), '0');
  assert.equal(sourceNumber(''), '—');
  assert.equal(sourceQuantity({ quantity: 0, unit: 'pcs' }), '0 pcs');
  assert.equal(sourceQuantity({ quantity: 12.125, quantityText: '12.1250 kg' }), '12.125 kg');
});

test('result popups distinguish review holds and uncertain writes from verified success', () => {
  const row = { voucherNumber: 'POPL/1441/26-27', description: 'PUMA\n7BX30 + 15BX24' };
  const held = dispatchActionResult({ state: 'REVIEW_REQUIRED', flags: [
    { severity: 'block', reason: 'Confirm the JOB.' }, { severity: 'block', reason: 'Confirm the JOB.' },
    { severity: 'visibility', reason: 'Extra note' },
  ] }, row);
  assert.equal(held.tone, 'warning');
  assert.deepEqual(held.issues, ['Confirm the JOB.']);
  assert.equal(held.voucherNumber, row.voucherNumber);
  assert.equal(dispatchActionResult({ state: 'POSTED' }, row).tone, 'success');
  assert.equal(dispatchActionResult({ state: 'VERIFICATION_REQUIRED' }, row).tone, 'warning');
});
