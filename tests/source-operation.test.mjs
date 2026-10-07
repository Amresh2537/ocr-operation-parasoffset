import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { propagatePageOperations, sourceOperationMissing, operationSelectionRequired, sourceProcessLabel } from '../src/lib/source-operation.mjs';
import { rankOperationCandidates, operationGroup } from '../src/lib/operation-matcher.mjs';
import { saveBlock } from '../src/lib/save-eligibility.mjs';
test('only explicit per-page JSON operation propagates; row process wins and pages do not bleed', () => {
  const rows = propagatePageOperations({ pageHeaders: [{ page: 1, operation: 'LAMINATION' }], pageOperations: { 3: 'FOLDING' }, entries: [{ page: 1, processType: null }, { page: 1, processType: 'FOILING' }, { page: 2, processType: null }, { page: 3, processType: null }] });
  assert.deepEqual(rows.map(r => r.processType), ['LAMINATION', 'FOILING', null, 'FOLDING']); assert.equal(rows[0].processSource, 'json-page'); assert.equal(rows[2].sourceOperationMissing, true);
});
test('the five missing source operations stay missing, including old guessed post-press FITTING', () => {
  const d = JSON.parse(readFileSync(new URL('../public/pdf-extraction-3-files.json', import.meta.url)));
  assert.equal(d.documents.flatMap(propagatePageOperations).filter(r => r.sourceOperationMissing).length, 5);
  assert.equal(sourceOperationMissing({ fileName: 'post press (2).pdf', page: 2, processType: 'FITTING' }), true);
});
test('missing source operation cannot save until an ERP dropdown choice is explicitly reviewed', () => {
  const row = { status: 'MATCHED', reviewed: true, jobNumber: 2, jobName: 'Book', jobCardNumber: 1, sourceOperationMissing: true, selectedOperationId: 12, actualMachineId: 7 };
  assert.equal(saveBlock(row).reasonCode, 'operation_missing'); assert.equal(operationSelectionRequired(row), true);
  assert.equal(saveBlock({ ...row, operationConfirmedByReviewer: true }), null);
  assert.equal(saveBlock({ ...row, selectedOperationId: null, operationConfirmedByReviewer: true }).reasonCode, 'operation_missing');
});
test('renamed files cannot change operation grouping or an explicit row operation match', () => {
  const operations = [{ operationId: 1, operationName: 'Thread Sewing' }];
  const a = rankOperationCandidates(operations, { filename: 'printing (6).pdf', processType: 'SEWING' });
  const b = rankOperationCandidates(operations, { filename: 'binding (4).pdf', processType: 'SEWING' });
  assert.deepEqual(a, b); assert.equal(a.autoSelected.operationId, 1); assert.equal(operationGroup({ filename: 'printing.pdf' }), null);
});


test('legacy guessed operation is labelled missing until reviewer confirms the actual ERP dropdown choice', () => {
  const legacy={fileName:'post press (2).pdf',page:2,processType:'FITTING'};
  assert.equal(sourceProcessLabel(legacy),'Operation missing');
  assert.equal(sourceProcessLabel({...legacy,operationConfirmedByReviewer:true,operationName:'Lamination'}),'Manual ERP: Lamination');
});
