import test from 'node:test';
import assert from 'node:assert/strict';
import { suggestMissingSourceOperation } from '../src/lib/operation-matcher.mjs';
import { operationSelectionRequired } from '../src/lib/source-operation.mjs';
const source = { jobCardNumber: 276, sourceMachineName: 'CD-102-4', sourceOperationMissing: true };
const machine = { id: 5, name: 'CD 102 4' };
const printing = { operationId: 5102, operationName: 'PRINTING', jobCardNumber: 276, machineId: 5 };
test('unique job-card operation on confirmed PDF machine is suggested but still requires review', () => {
  const result = suggestMissingSourceOperation([printing], source, machine);
  assert.equal(result.operation.operationId, 5102);
  assert.equal(operationSelectionRequired({ ...source, selectedOperationId: result.operation.operationId }), true);
});
test('different processes on one machine never produce a missing-operation guess', () => {
  assert.equal(suggestMissingSourceOperation([printing, { ...printing, operationId: 5103, operationName: 'UV COATING' }], source, machine), null);
});
test('multiple printing components require a clear item match', () => {
  const ops = [{ ...printing, component: 'Unicorn English' }, { ...printing, operationId: 5103, component: 'Unicorn Hindi' }];
  assert.equal(suggestMissingSourceOperation(ops, source, machine), null);
  assert.equal(suggestMissingSourceOperation(ops, { ...source, reference: 'Hindi' }, machine).operation.operationId, 5103);
});
test('missing header, unconfirmed machine, another job card and manual lamination do not infer an operation', () => {
  assert.equal(suggestMissingSourceOperation([printing], { ...source, sourceMachineName: '' }, machine), null);
  assert.equal(suggestMissingSourceOperation([printing], source, null), null);
  assert.equal(suggestMissingSourceOperation([{ ...printing, jobCardNumber: 277 }], source, machine), null);
  assert.equal(suggestMissingSourceOperation([{ ...printing, operationName: 'MANUAL LAMINATION' }], source, machine), null);
});
test('page operation suggestions use process and item matching without changing source provenance', () => {
  const result = suggestMissingSourceOperation([printing], { ...source, processType: 'PRINTING' }, null);
  assert.equal(result.operation.operationId, 5102);
  assert.equal(source.sourceOperationMissing, true);
});
