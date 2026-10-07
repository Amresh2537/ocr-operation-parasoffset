import test from 'node:test';
import assert from 'node:assert/strict';
import { duplicateMessage, findErpDuplicate, productionDuplicateKey } from '../src/lib/production-duplicate.mjs';
const candidate = { jobCardNumber: 961, selectedOperationId: 15949, workDate: '2026-08-29', quantity: 5010, actualMachineId: 40 };
test('key includes JC, operation, quantity and date; machine is ignored', () => {
  assert.equal(productionDuplicateKey(candidate), '961|15949|5010|2026-08-29|Day');
  assert.notEqual(productionDuplicateKey(candidate), productionDuplicateKey({ ...candidate, workDate: '2026-09-01', actualMachineId: 41 }));
  assert.equal(productionDuplicateKey(candidate), productionDuplicateKey({ ...candidate, actualMachineId: 41 }));
  assert.notEqual(productionDuplicateKey(candidate), productionDuplicateKey({ ...candidate, quantity: 5009 }));
  assert.notEqual(productionDuplicateKey(candidate), productionDuplicateKey({ ...candidate, selectedOperationId: 1 }));
});
for (const [name, changes, duplicate] of [['same date', {}, true], ['different date', { workDate: '2026-09-01' }, false], ['different machine', { actualMachineId: 41 }, true], ['different quantity', { completedQty: 5011 }, false]]) {
  test(`ERP duplicate rule: ${name}`, () => {
    const completion = { id: 2502, workDate: candidate.workDate, completedQty: candidate.quantity, actualMachineId: candidate.actualMachineId, recordedBy: 'erp-user-7', ...changes };
    assert.equal(Boolean(findErpDuplicate([completion], candidate)), duplicate);
  });
}
test('ERP operation/JC IDs, when present, must match the scoped source', () => {
  assert.equal(findErpDuplicate([{ completedQty: 5010, operationId: 2 }], candidate), null);
  assert.equal(findErpDuplicate([{ completedQty: 5010, jobCardNumber: 2 }], candidate), null);
});
test('duplicate reason includes when, who and ERP completion reference, or unverified fields', () => {
  const reason = duplicateMessage({ completionId: 2502, savedAt: new Date('2026-09-18T10:00:00Z'), savedBy: 'reviewer-7' });
  assert.match(reason, /2026-09-18T10:00:00.000Z/); assert.match(reason, /reviewer-7/); assert.match(reason, /Completion ID: 2502/);
  assert.match(duplicateMessage({}), /unverified date.*Unknown user \(unverified\).*Completion ID: unverified/);
});


test('Mongo duplicate reason identifies the original row and completion', () => {
  const reason = duplicateMessage({ _id: 'prior-row', completionId: 2502, fileName: 'printing.pdf', page: 7, sourceRow: 'Row 3', shift: 'Day' });
  assert.match(reason, /Completion ID: 2502/);
  assert.match(reason, /Row ID: prior-row/);
  assert.match(reason, /printing.pdf.*Page 7.*Row 3/);
});


test('pending duplicate identifies its row without claiming it was saved to ERP', () => {
  const reason = duplicateMessage({ _id: 'pending-row', status: 'PENDING_REVIEW', shift: 'Day' });
  assert.match(reason, /Row ID: pending-row/);
  assert.match(reason, /Status: PENDING_REVIEW/);
  assert.match(reason, /ERP completion ID: unverified/);
  assert.doesNotMatch(reason, /Already entered/);
});
