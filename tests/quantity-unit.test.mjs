import test from 'node:test';
import assert from 'node:assert/strict';
import { quantityUnitWarning } from '../src/lib/quantity-unit.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

const { validateMatch, matchWarnings, completionPayload } = await applicationModule('src/lib/erp-mapping.js', {}, new Set());
const source = {
  jobNumber: 1139, jobCardNumber: 1139, jobName: 'Fresh from the word (Margdarshan)',
  selectedOperationId: 18529, actualMachineId: 41, sourceMachineName: 'ASTER',
  processType: 'THREAD SEWING', quantity: 120, unit: 'books', workDate: '2026-10-14',
  rawText: 'Header: Aster | Row: Thread=5, Section=12, totalbook=120, totalSection=1440',
};
const operation = { operationId: 18529, operationName: 'SEWING', unit: 'sheets', pendingQty: 101000 };

test('thread sewing source books can be reviewed against ERP sheets with an explicit quantity warning', () => {
  assert.deepEqual(validateMatch(source, operation, { id: 41, name: 'ASTER' }), []);
  const warning = quantityUnitWarning(source, operation);
  assert.match(warning, /PDF unit “books” differs from ERP unit “sheets”/);
  assert.match(warning, /120 sheets.*SEWING.*18529/);
  assert.ok(matchWarnings(source, operation).includes(warning));
  assert.equal(completionPayload(source, 'attempt').completedQty, 120);
  assert.equal(source.unit, 'books');
});

test('unit aliases do not warn and missing ERP units still block validation', () => {
  for (const [pdf, erp] of [['book', 'books'], ['Sheet', 'sheets'], ['pcs', 'pieces']]) {
    assert.equal(quantityUnitWarning({ unit: pdf }, { unit: erp }), null);
  }
  assert.equal(quantityUnitWarning(source), null);
  assert.ok(validateMatch(source, { ...operation, unit: '' }, { id: 41, name: 'ASTER' }).includes('Selected ERP operation has no quantity unit'));
});

test('unit warnings change with the quantity, operation or fresh ERP unit', () => {
  const warning = quantityUnitWarning(source, operation);
  assert.notEqual(quantityUnitWarning({ ...source, quantity: 1440 }, operation), warning);
  assert.notEqual(quantityUnitWarning(source, { ...operation, operationId: 18530 }), warning);
  assert.notEqual(quantityUnitWarning(source, { ...operation, unit: 'pieces' }), warning);
});
