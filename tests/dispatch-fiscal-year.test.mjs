import test from 'node:test';
import assert from 'node:assert/strict';
import { fmsEntriesForVoucherYear } from '../src/lib/dispatch-fiscal-year.mjs';
test('reused JOB numbers are filtered to the source fiscal year, including the April boundary', () => {
  const entries = [{ id: 1, date: '08/10/2025' }, { id: 2, date: '16/09/2026' }, { id: 3, date: '2027-03-31' }, { id: 4, date: '2027-04-01' }];
  assert.deepEqual(fmsEntriesForVoucherYear(entries, '2026-10-31').map(row => row.id), [2, 3]);
  assert.deepEqual(fmsEntriesForVoucherYear(entries, '2026-03-31').map(row => row.id), [1]);
  assert.equal(fmsEntriesForVoucherYear(entries, undefined), entries);
});
