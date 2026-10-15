import test from 'node:test';
import assert from 'node:assert/strict';
import { sectionAlphabet, sectionTotalKey, sectionTotalBlock, sectionTotalOptions, sectionTotalChanges } from '../src/lib/section-total.mjs';

const row = (index, quantity, patch = {}) => ({ id: String(index), fileId: 'register', fileName: 'printing.pdf',
  page: 1, sourceRow: `Page 1 Section A Row ${index}`, jobNumber: 1182, quantity,
  status: 'PENDING_REVIEW', workDate: '2026-09-28', shift: 'Day', unit: 'sheets',
  processType: 'PRINTING', sourceMachineName: 'SM102', extractionConfidence: 95,
  reference: `signature ${index}`, printSpec: '4 colour 1 set', rawText: `${quantity} x 4 col 1 set ${index} A`,
  originalSource: { quantity, jobNumber: 1182 }, ...patch });

test('job 1182 signatures become one completion quantity with all source evidence', () => {
  const rows = [4480, 4480, 4500, 4500, 4500, 4500, 2350, 4480, 4483, 4465, 2].map((qty, i) => row(i + 1, qty));
  const changes = sectionTotalChanges(rows, 'reviewer');
  assert.equal(changes.quantity, 42740);
  assert.equal(changes.extractedQuantity, changes.quantity);
  assert.equal(changes.originalSource.quantity, changes.quantity);
  assert.equal(changes.sectionTotal.rowCount, 11);
  assert.equal(changes.sectionTotal.rows[1].quantity, 4480);
  assert.equal(changes.status, 'PENDING_REVIEW');
  assert.equal(changes.reviewed, false);
  assert.match(changes.reference, /signature 11/);
  assert.equal(rows[0].quantity, 4480);
});

test('alphabet comes from section header, never signature A/B suffix', () => {
  assert.equal(sectionAlphabet(row(1, 4480, { rawText: '4480 x 4 col 1 set 5 B' })), 'A');
  assert.equal(sectionAlphabet(row(1, 4480, { sourceRow: 'Row 1' })), null);
  assert.equal(sectionAlphabet(row(1, 4480, { sourceRow: 'Row 1', sectionLabel: 'B' })), 'B');
});

test('sections, pages, files and jobs stay separate', () => {
  const rows = [row(1, 100), row(2, 200), row(3, 500, { sourceRow: 'Page 1 Section B Row 3' })];
  assert.equal(sectionTotalOptions(rows).length, 1);
  assert.equal(sectionTotalOptions(rows)[0].quantity, 300);
  for (const patch of [{ page: 2 }, { jobNumber: 1183 }, { fileId: 'other' }, { sourceRow: 'Section B Row 2' }]) {
    assert.notEqual(sectionTotalKey(rows[0]), sectionTotalKey(row(2, 200, patch)));
    assert.ok(sectionTotalBlock([rows[0], row(2, 200, patch)]));
  }
});

test('incompatible dates, shifts, units, sides, source machines cannot merge', () => {
  for (const patch of [{ workDate: '2026-09-29' }, { shift: 'Night' }, { unit: 'books' }, { side: 'Back' },
    { processType: 'FOLDING' }, { sourceMachineName: 'KBA' }]) {
    assert.ok(sectionTotalBlock([row(1, 100), row(2, 200, patch)]));
  }
});

test('JC 1299 gets distinct Front, Back and unspecified-side totals with aliases preserved', () => {
  const rows = [row(1,100,{jobNumber:1299,side:'Front'}),row(2,200,{jobNumber:1299,side:'F'}),
    row(3,300,{jobNumber:1299,side:'Back'}),row(4,400,{jobNumber:1299,side:'B'}),
    row(5,500,{jobNumber:1299,side:null}),row(6,600,{jobNumber:1299,side:null})];
  const options = sectionTotalOptions(rows);
  assert.deepEqual(options.map(option => [option.sideLabel,option.quantity]), [['Front',300],['Back',700],['Side unspecified',1100]]);
  assert.ok(options.every(option => option.block === null));
  assert.equal(sectionTotalChanges(options[0].rows,'reviewer').side,'Front');
  assert.equal(sectionTotalChanges(options[1].rows,'reviewer').side,'Back');
  assert.equal(sectionTotalChanges(options[2].rows,'reviewer').side,null);
  assert.ok(sectionTotalBlock([rows[0],rows[2]]));
});

test('saved, queued, uncertain writes, duplicate and previous total rows cannot merge', () => {
  for (const patch of [{ status: 'SAVED' }, { status: 'DUPLICATE' }, { attemptId: 'write' }, { trialCompletionId: 1 },
    { saveQueue: { status: 'PREPARING' } }, { saveQueue: { status: 'QUEUED' } }, { saveQueue: { status: 'RUNNING' } }, { sectionTotal: { rowCount: 2 } }]) {
    assert.throws(() => sectionTotalChanges([row(1, 100), row(2, 200, patch)], 'reviewer'));
  }
});

test('missing, zero, negative, nonnumeric and infinite quantities block aggregation', () => {
  for (const qty of [null, 0, -1, '100', NaN, Infinity]) {
    assert.ok(sectionTotalBlock([row(1, 100), row(2, qty)]));
  }
});

test('incomplete extraction cannot create a misleading section total', () => {
  assert.match(sectionTotalBlock([row(1, 100), row(2, 200, { documentComplete: false })]), /Complete PDF extraction/);
});

test('reviewed unsaved rows are included, and the aggregate requires fresh mapping', () => {
  const rows = [row(1, 100, { status: 'MATCHED', reviewed: true, selectedOperationId: 7, actualMachineId: 12 }), row(2, 200)];
  assert.equal(sectionTotalOptions(rows)[0].rows.length, 2);
  assert.equal(sectionTotalOptions(rows)[0].quantity, 300);
  const changes = sectionTotalChanges(rows, 'reviewer');
  assert.equal(changes.selectedOperationId, null);
  assert.equal(changes.actualMachineId, null);
  assert.equal(changes.operationConfirmedByReviewer, false);
  assert.equal(changes.reviewed, false);
});

test('signature references 7-A and 5-B can combine; sheet unit aliases are equivalent', () => {
  const rows = [row(1, 100, { side: '7-A', unit: 'sheet' }), row(2, 200, { side: '5-B', unit: 'sheets' })];
  assert.equal(sectionTotalBlock(rows), null);
  const total = sectionTotalChanges(rows, 'reviewer');
  assert.equal(total.quantity, 300);
  assert.equal(total.side, null);
  assert.equal(total.sectionTotal.rows[1].side, '5-B');
  assert.ok(sectionTotalBlock([row(1, 100, { side: 'F' }), row(2, 200, { side: 'Back' })]));
});

test('missing quantity produces an incomplete preview rather than claiming a total', () => {
  const options = sectionTotalOptions([row(1, 100, { status: 'MATCHED' }), row(2, null)]);
  assert.equal(options[0].incomplete, true);
  assert.match(options[0].block, /Section A Row 2/);
});

test('binding and post-press groups without alphabet headings get the same total flow', () => {
  for (const processType of ['FOLDING', 'PACKING', 'DIE CUTTING']) {
    const rows = [row(1, 100, { sourceRow: 'Row 1', processType }), row(2, 200, { sourceRow: 'Row 2', processType })];
    const option = sectionTotalOptions(rows)[0];
    assert.equal(option.label, 'Job group');
    assert.equal(option.quantity, 300);
    assert.equal(option.block, null);
    assert.equal(sectionTotalChanges(rows, 'reviewer').sectionTotal.label, 'Job group');
  }
});

test('named jobs without a job number can total, but missing identity and different named sections stay separate', () => {
  const rows = [row(1, 100, { sourceRow: 'Row 1', jobNumber: null, jobName: 'Life on Earth' }), row(2, 200, { sourceRow: 'Row 2', jobNumber: null, jobName: 'Life on Earth' })];
  assert.equal(sectionTotalOptions(rows)[0].quantity, 300);
  assert.equal(sectionTotalKey({ ...rows[0], jobName: null }), null);
  assert.notEqual(sectionTotalKey({ ...rows[0], sectionLabel: 'Cover' }), sectionTotalKey({ ...rows[1], sectionLabel: 'Inner' }));
});

test('uncertainties and low confidence in any member remain visible on total', () => {
  const changes = sectionTotalChanges([row(1, 100), row(2, 200, { uncertainties: ['Check date'], extractionConfidence: 65, dateNeedsConfirmation: true, sourceOperationMissing: true })], 'reviewer');
  assert.deepEqual(changes.uncertainties, ['Check date']);
  assert.equal(changes.extractionConfidence, 65);
  assert.equal(changes.dateNeedsConfirmation, true);
  assert.equal(changes.sourceOperationMissing, true);
  assert.equal(changes.groupConfirmation, null);
});
