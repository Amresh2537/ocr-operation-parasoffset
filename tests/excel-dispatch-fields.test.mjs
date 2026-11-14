import test from 'node:test';
import assert from 'node:assert/strict';
import { excelDispatchFields, missingExcelDispatchFields } from '../src/lib/excel-dispatch-fields.mjs';
const document = { voucherNumber: '2407/2026-27', voucherTypeName: 'GST SALE', date: '2026-10-31', partyName: 'VEE PEE', linkedDnNos: 'POPL/1320/26-27' };

test('printed references map to database fields including LOT without substituting a DN for the dispatch document field', () => {
  const { fields, refs } = excelDispatchFields(document, { itemName: 'PRINTING', description: 'LOT:- 164\nS.No 2670, JOB:- 1371', quantity: 5050, rate: '1', amount: '5050' });
  assert.equal(fields.jobReference, '1371');
  assert.equal(fields.serialReference, '2670');
  assert.equal(fields.lotReference, '164');
  assert.equal(fields.challanNo, '');
  assert.equal(fields.linkedDnNos, document.linkedDnNos);
  assert.deepEqual(refs.pairs, [{ serial: '2670', job: '1371' }]);
});

test('all multi-job pairs are preserved and neither first job nor first serial is chosen', () => {
  const { fields, refs } = excelDispatchFields(document, { itemName: 'PRINTING', description: 'S.No 2424, JOB:- 1216\nS.No 2191, JOB:- 1053', quantity: 3100 });
  assert.equal(fields.jobReference, '');
  assert.equal(fields.serialReference, '');
  assert.deepEqual(refs.jobs, ['1216', '1053']);
  assert.deepEqual(refs.serials, ['2424', '2191']);
  assert.equal(refs.allocationRequired, true);
  assert.equal(missingExcelDispatchFields(fields, refs).includes('jobReference'), false);
});

test('charges without printed references remain distinct from the neighbouring job-bearing invoice item', () => {
  const { fields, refs } = excelDispatchFields(document, { itemName: 'Bundle', quantity: 6, rate: 0, amount: 0 });
  const missing = missingExcelDispatchFields(fields, refs);
  assert.ok(missing.includes('jobReference'));
  assert.ok(missing.includes('serialReference'));
  assert.ok(!missing.includes('rate'));
  assert.ok(!missing.includes('amount'));
});
