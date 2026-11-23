import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchReviewSummary } from '../src/lib/dispatch-review-summary.mjs';

test('review facts show saved corrections while preserving the original invoice fields', () => {
  const row = { voucherNumber: '2565/2026-27', jobReference: '1310', serialReference: '2582', challanNo: '', linkedDnNos: '',
    overrides: { values: { jobCardNo: '1311', serialReference: '2583', challanNo: '1971', linkedDnNos: 'POPL/1402/26-27' } } };
  const summary = dispatchReviewSummary(row);
  const field = label => summary.source.find(item => item.label === label);
  assert.equal(field('Challan / dispatch document').value, '1971');
  assert.equal(field('Linked DN').value, 'POPL/1402/26-27');
  assert.equal(field('JOB').value, '1311');
  assert.equal(field('S.No').value, '2583');
  assert.equal(row.linkedDnNos, '');
  assert.equal(row.jobReference, '1310');
});
