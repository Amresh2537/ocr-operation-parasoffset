import test from 'node:test';
import assert from 'node:assert/strict';
import { plateCandidates, plateValidation, plateExtractionSchema, plateApprovalIssues } from '../src/lib/plate-rules.mjs';

const row = { page: 1, rawText: 'Job no 1226 Set-152 Surbhi THF 1kg; top 1 set 5 col 790x1030 CD CP32mm 175#', jobNumber: '1226', jobDescription: 'Surbhi THF 1kg', component: 'Top', sets: 1, colours: 5, writtenPlates: null, size: '790 x 1030', specifications: 'Set-152 CD CP32mm 175#', workDate: '2026-09-30', action: 'made', uncertainties: [], reviewNote: '' };
const cards = [{ id: 10, jobCardNumber: 1250, jobNumber: 1226, status: 'Artwork', productItems: [{ id: 20, nameOfJob: 'Surbhi THF 1kg' }, { id: 21, nameOfJob: 'Surbhi THF 14kg' }] }];
const candidate = plateCandidates(cards, row)[0];
const selectedRow = { ...row, cardKey: candidate.cardKey, itemKey: candidate.items[0].key };
test('matches distinct ERP job number and card number; keeps separate items', () => {
  assert.equal(candidate.idMatch, true);
  assert.equal(candidate.jobCardNumber, 1250);
  assert.equal(candidate.jobNumber, '1226');
  assert.equal(candidate.items.length, 2);
  assert.equal(candidate.items[0].name, 'Surbhi THF 1kg');
});
test('uses sets × colours, without treating set reference/specifications as quantities', () => {
  const parsed = plateExtractionSchema.parse({ rows: [row] }).rows[0];
  assert.equal(parsed.writtenPlates, null);
  assert.equal(plateValidation(selectedRow, candidate).calculatedPlates, 5);
  assert.equal(plateValidation(selectedRow, candidate).canApprove, true);
});
test('written discrepancy requires reviewer explanation and preserves written value', () => {
  const mismatch = { ...selectedRow, writtenPlates: 3 };
  assert.equal(plateValidation(mismatch, candidate).canApprove, false);
  const result = plateValidation({ ...mismatch, reviewNote: 'Confirmed 3 plates; remaining two are already available.' }, candidate);
  assert.equal(result.canApprove, true);
  assert.equal(result.calculatedPlates, 5);
  assert.equal(mismatch.writtenPlates, 3);
});
test('a note cannot override missing quantities, missing ERP item, closed job or unclear action', () => {
  for (const mutation of [{ sets: null }, { colours: null }, { itemKey: 'forged' }, { action: 'unclear' }, { component: null }]) {
    assert.equal(plateValidation({ ...selectedRow, ...mutation, reviewNote: 'Confirmed' }, candidate).canApprove, false);
  }
  assert.equal(plateValidation({ ...selectedRow, reviewNote: 'Confirmed' }, { ...candidate, closed: true }).canApprove, false);
  assert.equal(plateValidation({ ...selectedRow, reviewNote: 'Confirmed' }, null).canApprove, false);
});
test('number and description conflicts require acknowledgement', () => {
  const changedRow = { ...selectedRow, jobNumber: '1296', jobDescription: 'A completely different customer catalogue' };
  const changed = plateCandidates(cards, changedRow)[0];
  assert.equal(changed.idMatch, false);
  assert.equal(changed.nameConflict, true);
  assert.equal(plateValidation(changedRow, changed).canApprove, false);
  assert.equal(plateValidation({ ...changedRow, reviewNote: 'Checked source and ERP item with department' }, changed).canApprove, true);
});
test('uncertainty cannot silently disappear during approval', () => {
  assert.equal(plateValidation({ ...selectedRow, uncertainties: ['Unclear ditto mark'] }, candidate).canApprove, false);
});

test('date errors distinguish a missing date from the exact rejected field value', () => {
  const validate = workDate => plateValidation({ ...selectedRow, workDate }, candidate, { confirmed: true });
  assert.ok(validate(null).pendingIssues.some(issue => issue.includes('Register date is missing')));
  assert.ok(validate('26-10-26').pendingIssues.some(issue => issue.includes('Entered register date: "26-10-26"')));
  assert.ok(validate('31/02/2026').pendingIssues.some(issue => issue.includes('valid calendar date')));
  assert.equal(validate('2026-10-26').canApprove, true);
});

test('approval only lists pending actions after transcription has been reviewed', () => {
  const pending = { ...selectedRow, rowId: 'point-1', included: true, sets: null, uncertainties: ['Cropped description'], reviewed: true };
  assert.deepEqual(plateApprovalIssues([pending])[0].issues, ['Enter plate quantity, or sets and colours, for this item.']);
  assert.ok(plateValidation(pending, candidate).issues.includes('Cropped description'));
});
test('cancelled points need review acknowledgement without quantities or ERP selection', () => {
  const cancelled = { ...row, rowId: 'cancelled', included: true, action: 'cancelled', sets: null, colours: null, uncertainties: ['BK cancelled by P.T.S'] };
  assert.match(plateApprovalIssues([cancelled])[0].issues[0], /tick.*Reviewed/);
  assert.deepEqual(plateApprovalIssues([{ ...cancelled, reviewed: true }]), []);
});
test('explained discrepancies do not obscure a missing ERP selection', () => {
  const pending = { ...selectedRow, rowId: 'point-1', included: true, itemKey: '', writtenPlates: 1, reviewNote: 'One new plate; existing plates reused.' };
  assert.deepEqual(plateApprovalIssues([pending])[0].issues, ['Select an ERP item.']);
});

test('explicit plate quantity works without sets and colours after one register confirmation', () => {
  const pending = { ...selectedRow, included: true, sets: null, colours: null, writtenPlates: 4, uncertainties: ['Faint print'], reviewed: false };
  assert.equal(plateValidation(pending, candidate, { confirmed: true }).canApprove, true);
  assert.deepEqual(plateApprovalIssues([pending], { confirmed: true }), []);
  assert.equal(plateValidation({ ...pending, writtenPlates: null }, candidate, { confirmed: true }).canApprove, false);
});
