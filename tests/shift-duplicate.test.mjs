import test from 'node:test';
import assert from 'node:assert/strict';
import { completionShift, findMongoDuplicate, findErpDuplicate, duplicateMessage, productionDuplicateKey } from '../src/lib/production-duplicate.mjs';
import { ensureLiveSaveIndex } from '../src/lib/live-save-index.mjs';
const candidate = { jobCardNumber: 779, selectedOperationId: 13735, quantity: 100, workDate: '2026-09-28', shift: 'Day', shiftDefaultedToDay: true };
for (const [name, changes, blocked] of [['same shift', {}, true], ['Day vs Night', { shift: 'Night' }, false], ['different date', { workDate: '2026-09-29' }, false], ['different quantity', { quantity: 101 }, false], ['machine ignored', { actualMachineId: 99 }, true]]) {
 test(`Mongo and ERP shift duplicate: ${name}`, () => {
  const previous = { ...candidate, ...changes, completionId: 44 };
  assert.equal(Boolean(findMongoDuplicate([previous], candidate)), blocked);
  assert.equal(Boolean(findErpDuplicate([{ ...previous, completedQty: previous.quantity, id: 44 }], candidate)), blocked);
 });
}
test('legacy Mongo no-shift is Day and collision explains reviewer correction', () => {
 const prior = { ...candidate, shift: undefined };
 assert.ok(findMongoDuplicate([prior], candidate));
 assert.equal(findMongoDuplicate([prior], { ...candidate, shift: 'Night' }), null);
 assert.match(duplicateMessage(prior, candidate), /Shift: Day.*Shift defaulted to Day; reviewer may change shift/);
});
test('ERP shift missing or contradictory is unverified; strongest known collision wins', () => {
 const unknown = { id: 4506, completedQty: 100, workDate: candidate.workDate, remarks: '' };
 for (const shift of ['Day', 'Night']) {
  const found = findErpDuplicate([unknown], { ...candidate, shift });
  assert.equal(found.duplicateShiftUnverified, true);
  assert.match(duplicateMessage(found, { ...candidate, shift }), /Warning: ERP completion ID: 4506.*shift unverified/);
 }
 assert.equal(completionShift({ shift: 'Day', remarks: 'Shift: Night' }), null);
 assert.equal(findErpDuplicate([unknown, { ...unknown, id: 77, remarks: 'Shift: Day' }], candidate).id, 77);
});
test('known ERP remarks and historic page markers resolve shift without machine', () => {
 assert.equal(completionShift({ remarks: 'Source checked | Shift: Night | Drive import abc' }), 'Night');
 assert.equal(completionShift({ remarks: 'File foo.pdf page 8 row Page 8 Night Row 5 | Reference Book' }), 'Night');
 assert.equal(completionShift({ remarks: 'Night book.pdf' }), null);
 assert.equal(productionDuplicateKey(candidate).split('|').at(-1), 'Day');
});
test('shift index exists before removal of old date-only index; unrelated indexes survive', async () => {
 const calls = [];
 await ensureLiveSaveIndex({ createIndex: async (key, options) => { assert.equal(key.shift, 1); assert.deepEqual(options.partialFilterExpression.shift.$in, ['Day', 'Night']); calls.push('create'); }, listIndexes: () => ({ toArray: async () => [{ name: 'live_date_submission_unique', unique: true, key: { jobCardNumber: 1, selectedOperationId: 1, quantity: 1, workDate: 1 } }, { name: 'unrelated', unique: true, key: { foo: 1 } }] }), dropIndex: async name => calls.push(name) });
 assert.deepEqual(calls, ['create', 'live_date_submission_unique']);
});
