import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchOrderOptions } from '../src/lib/dispatch-order-options.mjs';

const row = { id: 'line', voucherDate: '2026-11-25', partyName: 'VEE PEE', candidateOrders: [
  { id: 1, jobCardNo: 1466 }, { id: 2, jobCardNo: 1545 }, { id: 3, jobCardNo: 1400 },
] };
const fix = { jobCardNo: '1466', serialReference: '2813' };
const lookup = { lineId: 'line', voucherDate: row.voucherDate, partyName: row.partyName,
  jobCardNo: '1466', serialNumber: '2813', status: 'matched', orders: row.candidateOrders };

test('a printed S.No never shows broad saved customer candidates before a scoped lookup', () => {
  assert.deepEqual(dispatchOrderOptions(row, fix, null), []);
  assert.deepEqual(dispatchOrderOptions(row, fix, { ...lookup, loading: true }), []);
  assert.deepEqual(dispatchOrderOptions(row, fix, { ...lookup, error: 'ERP timeout' }), []);
  assert.deepEqual(dispatchOrderOptions(row, fix, { ...lookup, status: 'order_not_found' }), []);
});

test('only current JC orders from a completed serial lookup can appear', () => {
  assert.deepEqual(dispatchOrderOptions(row, fix, lookup), [row.candidateOrders[0]]);
  for (const changed of [{ lineId: 'previous-line' }, { jobCardNo: '1545' }, { serialNumber: '2814' }, { voucherDate: '2025-11-25' }, { partyName: 'Another buyer' }])
    assert.deepEqual(dispatchOrderOptions(row, fix, { ...lookup, ...changed }), []);
});

test('JC-only fallback excludes other JC numbers and preserves allocation exclusions and deduplication', () => {
  assert.deepEqual(dispatchOrderOptions(row, { jobCardNo: '001466' }, null), [row.candidateOrders[0]]);
  const allocated = { ...row, serialAllocation: { jobNo: 1466, serialNumber: 2813, excludedOrders: [{ id: 1 }] } };
  assert.deepEqual(dispatchOrderOptions(allocated, fix, lookup), []);
  assert.deepEqual(dispatchOrderOptions(row, fix, { ...lookup, orders: [...lookup.orders, lookup.orders[0]] }), [row.candidateOrders[0]]);
});
