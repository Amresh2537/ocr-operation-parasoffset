import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { automaticSourceIssues } from '../src/lib/automatic-source.mjs';
import { automaticSourceBlock } from '../src/lib/automatic-group.mjs';
import { groupRowView, erpGroupList } from '../src/lib/erp-groups.mjs';

const bundled = JSON.parse(readFileSync(new URL('../src/data/pre-extracted-production.json', import.meta.url)));
const printing = bundled.documents.find(document => document.fileName === 'printing__1_.pdf');
const entry = sourceRow => ({ ...printing.entries.find(row => row.sourceRow === sourceRow), _id: sourceRow,
  fileName: 'printing (6).pdf', status: 'PENDING_REVIEW', documentComplete: printing.complete, createdAt: new Date('2026-10-02') });

test('real supplied JC1182 reports low confidence and source uncertainty without claiming incomplete extraction', () => {
  const row = entry('Page 2 Section A Row 3');
  assert.equal(row.jobNumber, 1182); assert.equal(row.extractionConfidence, 85);
  const issues = automaticSourceIssues(row);
  assert.ok(issues.some(issue => issue.code === 'ocr_confidence_low' && /85%/.test(issue.reason)));
  assert.ok(issues.some(issue => issue.code === 'source_uncertainty' && /verification pending/.test(issue.reason)));
  assert.ok(!issues.some(issue => issue.code === 'extraction_incomplete'));
  assert.doesNotMatch(automaticSourceBlock(row), /extraction is incomplete/);
  assert.equal(groupRowView(row).extractionConfidence, 85);
});

test('unreadable quantity stays a separate issue alongside confidence and handwriting uncertainty', () => {
  const row = entry('Page 2 Section A Row 11');
  assert.equal(row.quantity, null);
  const issues = automaticSourceIssues(row);
  assert.ok(issues.some(issue => issue.code === 'quantity_invalid'));
  assert.ok(issues.some(issue => issue.code === 'ocr_confidence_low'));
  assert.equal(groupRowView(row).submitEligible, false);
});

test('unknown confidence and incomplete coverage have distinct reason codes and actions', () => {
  const row = entry('Page 2 Section A Row 3');
  const issues = automaticSourceIssues({ ...row, documentComplete: false, extractionConfidence: null });
  assert.ok(issues.some(issue => issue.code === 'ocr_confidence_missing'));
  assert.ok(issues.some(issue => issue.code === 'extraction_incomplete' && /Documents/.test(issue.action)));
  assert.equal(automaticSourceIssues({ ...row, attemptId: 'write-intent' })[0].code, 'needs_verification');
});

test('same ERP JC in one file retains different PDF identities and labels without merging source groups', () => {
  const rows = [entry('Page 2 Section A Row 3'), { ...entry('Page 2 Section A Row 3'), _id: 'different-pdf-job', jobNumber: 999 }];
  rows.forEach(row => { row.autoReadiness = { suggestedJobCardNumber: 1182 }; });
  const groups = erpGroupList(rows);
  assert.equal(groups.length, 2);
  assert.deepEqual(new Set(groups.map(group => group.sourceJobLabel)), new Set(['PDF Job 1182', 'PDF Job 999']));
});
