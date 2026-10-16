import test from 'node:test';
import assert from 'node:assert/strict';
import { correctedSourceJobNumber } from '../src/lib/source-job-number.mjs';
import { sourceJobNumber, jobNumberFromText } from '../src/lib/production-auto-match.js';
import { updateRowAnnotation } from '../src/lib/row-annotations.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';

const rawText = 'Header: CD-102-4 | Section: (D) Lacoppera (Job No - 118) Primer Bottle Box | Row: 2650 x 4 Colour 1 set';

test('source correction 118 to 1118 preserves OCR and clears the old ERP mapping', async () => {
  const originalSource = { jobNumber: 118, rawText };
  const row = { _id: 'row', status: 'PENDING_REVIEW', updatedAt: new Date(), jobNumber: 118, rawText, originalSource,
    jobCardNumber: 118, jobCardKey: 'old118', selectedOperationId: 10, actualMachineId: 5,
    autoReadiness: { suggestedJobCardNumber: 118 }, groupConfirmation: { reviewer: 'old' }, pendingSaveWarningToken: 'old' };
  const db = memorySaveDb({ entries: [row] });
  await updateRowAnnotation({ entries: db.collection('entries'), id: 'row', actor: { id: 'reviewer', name: 'Reviewer' },
    jobNumber: 1118, remark: 'PDF page 3 section D visibly says Job No 1118; OCR dropped a leading digit.' });
  assert.equal(row.jobNumber, 1118);
  assert.equal(row.localJobNumber, 1118);
  assert.equal(sourceJobNumber(row), 1118);
  assert.equal(row.rawText, rawText);
  assert.equal(row.originalSource.jobNumber, 118);
  assert.equal(row.resolutionHistory[0].confirmedValues.jobNumber, 1118);
  for (const field of ['jobCardNumber', 'jobCardKey', 'selectedOperationId', 'actualMachineId']) assert.equal(row[field], null);
  for (const field of ['autoReadiness', 'groupConfirmation', 'pendingSaveWarningToken']) assert.equal(row[field], undefined);
});

test('unconfirmed guesses cannot override raw job digits or change saved ERP identity', () => {
  assert.equal(sourceJobNumber({ jobNumber: 1118, rawText }), 118);
  assert.equal(correctedSourceJobNumber({ jobNumber: 118, localJobNumber: 1118 }), null);
  assert.equal(sourceJobNumber({ jobNumber: 118, localJobNumber: 1118, rawText, status: 'SAVED' }), 118);
  assert.equal(jobNumberFromText('Section: Lacoppera Job No - 1118'), 1118);
  assert.equal(jobNumberFromText('Section: Job No - 118'), 118, 'Never add a digit to other 118 rows automatically');
});

test('already saved rows keep their ERP number when a local annotation is corrected', async () => {
  const row = { _id: 'saved', status: 'ALREADY_SAVED', updatedAt: new Date(), jobNumber: 118, jobCardNumber: 118, completionId: 99, rawText };
  const db = memorySaveDb({ entries: [row] });
  await updateRowAnnotation({ entries: db.collection('entries'), id: 'saved', actor: { id: 'reviewer' }, jobNumber: 1118, remark: 'Source number correction for local history only' });
  assert.equal(row.jobNumber, 118);
  assert.equal(row.jobCardNumber, 118);
  assert.equal(row.completionId, 99);
  assert.equal(row.status, 'ALREADY_SAVED');
});
