import test from 'node:test';
import assert from 'node:assert/strict';
import { selectReviewCard, reviewSelectionIssue, suggestedReviewCardNumber } from '../src/lib/erp-review-selection.mjs';
import { approvedSaveRows } from '../src/lib/save-eligibility.mjs';
const card = { cardKey: 'jc60', jobCardNumber: 60 };
test('a group recommendation stays visible without becoming a confirmed selection', () => {
 const draft = selectReviewCard({ previousJobCardNumber: 1204, jobNumber: null }, null);
 assert.equal(suggestedReviewCardNumber(draft), '1204');
 assert.equal(draft.jobCardNumber, '');
 assert.equal(reviewSelectionIssue(draft, { requireExplicit: true }).code, 'job_card_missing');
 assert.equal(suggestedReviewCardNumber({ ...draft, jobNumber: 1259, previousJobCardNumber: 1269 }), '');
 assert.equal(suggestedReviewCardNumber(selectReviewCard(draft, card)), '');
});
test('explicit selection resolves JC validation; suggestion alone does not', () => {
 const suggestion = selectReviewCard({}, card, false);
 assert.equal(reviewSelectionIssue(suggestion, { requireExplicit: true }).code, 'job_card_missing');
 const selected = selectReviewCard(suggestion, card);
 assert.equal(reviewSelectionIssue(selected, { requireExplicit: true }).code, 'operation_missing');
 assert.equal(reviewSelectionIssue({ ...selected, selectedOperationId: 3183 }).code, 'machine_missing');
 assert.equal(reviewSelectionIssue({ ...selected, selectedOperationId: 3183, actualMachineId: 7 }, { requireExplicit: true }), null);
});
test('JC change resets dependent selections, names and confirmation flags', () => {
 const changed = selectReviewCard({ ...card, selectedOperationId: 3183, actualMachineId: 7, operationSelectionManual: true, operationName: 'FOLDING', jobNumberMatchConfirmed: true }, { cardKey: 'jc61', jobCardNumber: 61 });
 for (const key of ['selectedOperationId', 'actualMachineId', 'operationName']) assert.equal(changed[key], '');
 assert.equal(changed.jobNumberMatchConfirmed, false);
 assert.equal(changed.operationSelectionManual, false);
 assert.equal(reviewSelectionIssue(changed).code, 'operation_missing');
});
test('bulk save shares selection validation and excludes incomplete mappings', () => {
 const row = { status: 'MATCHED', reviewed: true, jobNumber: 59, jobCardNumber: 60, processType: 'FOLDING', selectedOperationId: 3183, actualMachineId: 7 };
 assert.equal(approvedSaveRows([row]).length, 1);
 assert.equal(approvedSaveRows([{ ...row, actualMachineId: null }]).length, 0);
 assert.equal(approvedSaveRows([{ ...row, selectedOperationId: null }]).length, 0);
});
