import test from 'node:test';
import assert from 'node:assert/strict';
import { nonProductionRowReason, productionOnlyExtraction } from '../src/lib/production-row-filter.mjs';
import { automaticSourceIssues } from '../src/lib/automatic-source.mjs';

const entry = (row, extra = {}) => ({ page: 4, sourceRow: 'Page 4 Row 7',
  rawText: `Header: SM-102 Ram Sewak Day | Section: Job No 1223 Polylab | Row: ${row}`,
  jobNumber: 1223, quantity: 3953, ...extra });

test('worker footers are excluded across Printing, Binding and Post Press even with inherited job/quantity', () => {
  for (const processType of ['PRINTING', 'BINDING', 'LAMINATION', null]) {
    for (const row of [
      'Ram Sewak — 9 am to 9 pm', 'Dinesh (9am to 9pm)',
      '1. Ram Sewak 09:00–21:00', 'Crew: Sachin, Amit, Anuj',
      'Workers: Sachin, Amit', 'Attendance: Ram Sewak — 12 working hours',
      'M/C: Sachin | Fitterman: Amit | Helper: Anuj',
      'Operator list: (1) Sachin (2) Amit', 'कर्मचारी: राम, दिनेश',
      'हाजिरी: रामसेवक, दिनेश', 'रामसेवक सुबह ९ बजे से रात ९ बजे',
    ]) assert.ok(nonProductionRowReason(entry(row, { processType })), `${processType}: ${row}`);
  }
});

test('production rows keep their operator, timings, small counts and missing quantity', () => {
  for (const row of [
    '② 3953 x Matt Varnish | Ram Sewak 9 am to 9 pm',
    'Qty 1800 | Time 6:50 | Final 8:00 | M/C: Sachin | Fitterman: Amit',
    'Job No 1209 Surbhi Agency | Time: 8:00 to 8:00',
    'Quantity: 2 boxes | Helper: Anuj',
    '500 | M/C: Sachin',
    'Job Name: Workers Handbook | Qty unclear',
    'व्याकरण भारती-5 | मात्रा अस्पष्ट',
    'Air India Foiling — count unreadable',
    'Start: 06:50 | Final: 08:00',
    'Sachin', // A name alone may be a title; never blacklist personal names.
  ]) assert.equal(nonProductionRowReason(entry(row, { quantity: null })), null, row);
  assert.equal(nonProductionRowReason({ quantity: 10, rawText: 'Header: crew Ram Sewak | Section: Book | Row: 10' }), null);
});

test('filter preserves physical source row numbers and subsequent production blocks', () => {
  const rows = [entry('Qty 100', { sourceRow: 'Page 4 Row 1' }),
    entry('Workers: Sachin, Amit', { sourceRow: 'Page 4 Row 2' }),
    entry('Qty 200', { sourceRow: 'Page 4 Night Row 3' })];
  const raw = { complete: true, page: 4, warnings: [], entries: rows };
  const filtered = productionOnlyExtraction(raw);
  assert.equal(filtered.complete, true);
  assert.deepEqual(filtered.entries.map(row => row.sourceRow), ['Page 4 Row 1', 'Page 4 Night Row 3']);
  assert.match(filtered.warnings[0], /Excluded 1 worker/);
  assert.equal(raw.entries.length, 3, 'Raw extraction remains available for audit/checkpoint replay');
  assert.equal(productionOnlyExtraction(filtered), filtered, 'Applying the guard again does not duplicate warnings');
  assert.deepEqual(productionOnlyExtraction({ ...raw, entries: [rows[1]] }).entries, []);
});

test('previously stored worker notes are blocked from automatic production saves', () => {
  const row = entry('Attendance: Sachin, Amit', { status: 'PENDING_REVIEW', jobName: 'Polylab',
    extractionConfidence: 99, processType: 'PRINTING', sourceMachineName: 'SM-102', workDate: '2026-10-13' });
  assert.ok(automaticSourceIssues(row).some(issue => issue.code === 'non_production_note'));
  assert.ok(!automaticSourceIssues(entry('Qty 3953 | M/C: Sachin', { status: 'PENDING_REVIEW' })).some(issue => issue.code === 'non_production_note'));
});
