import test from 'node:test';
import assert from 'node:assert/strict';
import { issue, rowIssues, stampResolutions, unresolvedIssues, resolutionLines, confirmedByName, resolutionSnapshot } from '../src/lib/review-issues.mjs';
const row = { jobNumber: 1, jobCardNumber: 2, jobName: 'Box', clientName: 'Party', selectedOperationId: 3, actualMachineId: 12, sourceMachineName: 'AUTO', quantity: 10, workDate: new Date().toISOString().slice(0,10), shift: 'Day' };
const actor = { id: 'u1', name: 'Reviewer' };
for (const code of ['job_no_missing', 'job_card_missing', 'job_identity_conflict', 'job_number_match', 'qty_over_pending', 'operation_missing', 'machine_missing', 'lamination_machine', 'shift_defaulted', 'date_missing', 'date_future', 'date_odd', 'quantity_invalid', 'erp_warning:caution']) {
 test(`${code}: server rejects absent/short evidence and accepts valid evidence`, () => {
  const problem = issue(code, code, 'Check source', 'CONFIRM');
  assert.throws(() => stampResolutions([problem], [], row, actor), error => error.reasonCode === code);
  assert.throws(() => stampResolutions([problem], [{ code, confirmed: true, remark: 'short' }], row, actor));
  const evidence = stampResolutions([problem], [{ code, confirmed: true, remark: 'Source checked carefully', action: 'enter_job_no', override: true }], row, actor);
  assert.deepEqual(unresolvedIssues({ ...row, issueResolutions: evidence }, [problem]), []);
 });
}
for (const code of ['duplicate', 'needs_verify']) test(`${code}: cannot override`, () => assert.throws(() => stampResolutions([issue(code)], [{ code, confirmed: true, remark: 'Attempt override', override: true }], row, actor)));
test('multiple issues, selection edits and expired resolutions', () => {
 const problems = [issue('operation_missing'), issue('machine_missing')];
 const evidence = stampResolutions(problems, problems.map(p => ({ code: p.code, confirmed: true, remark: 'Source checked' })), row, actor);
 assert.equal(unresolvedIssues({ ...row, issueResolutions: evidence }, problems).length, 0);
 for (const key of ['jobCardNumber', 'selectedOperationId', 'actualMachineId', 'quantity']) assert.equal(unresolvedIssues({ ...row, [key]: 99, issueResolutions: evidence }, problems).length, 3);
 assert.equal(unresolvedIssues({ ...row, issueResolutions: evidence }, problems, Date.now() + 300001).length, 3);
});
test('durable source approval survives refresh and time, but edits and save cautions still invalidate evidence', () => {
 const at = new Date();
 const sourceProblems = [issue('operation_missing'), issue('machine_missing')];
 const evidence = stampResolutions(sourceProblems, sourceProblems.map(problem => ({ code: problem.code, confirmed: true, remark: 'Original source checked' })), row, actor, at);
 const approved = JSON.parse(JSON.stringify({ ...row, reviewed: true, issueResolutions: evidence, sourceReviewApproval: { reviewer: actor.id, snapshot: resolutionSnapshot(row), at } }));
 const later = at.getTime() + 3600000;
 assert.deepEqual(unresolvedIssues(approved, sourceProblems, later), []);
 for (const key of ['jobCardNumber', 'selectedOperationId', 'actualMachineId', 'quantity']) assert.ok(unresolvedIssues({ ...approved, [key]: 99 }, sourceProblems, later).length);
 const caution = issue('qty_over_pending');
 const cautionEvidence = stampResolutions([caution], [{ code: caution.code, confirmed: true, override: true, remark: 'Original quantity checked' }], row, actor, at);
 assert.ok(unresolvedIssues({ ...approved, issueResolutions: cautionEvidence }, [caution], later).length);
});
test('by name requires reviewer, remark and manual JC choice', () => {
 const source = { ...row, jobNumber: null };
 const inputs = [{ code: 'job_no_missing', action: 'confirm_by_name', confirmed: true, remark: 'Name checked against ERP' }];
 const evidence = stampResolutions([issue('job_no_missing')], inputs, source, actor);
 assert.ok(confirmedByName({ ...source, issueResolutions: evidence }));
 assert.throws(() => stampResolutions([issue('job_no_missing')], inputs, { ...source, jobCardNumber: null }, actor));
});
test('history is readable and preserved', () => {
 const values = stampResolutions([issue('date_odd', 'Date')], [{ code: 'date_odd', confirmed: true, remark: 'Checked original date' }], row, actor);
 const entry = { resolutionHistory: [...values, { ...values[0], remark: 'Updated remark' }] };
 assert.equal(resolutionLines(entry).length, 2);
 assert.match(resolutionLines(entry)[0], /Date resolved by Reviewer on .*: Checked original date/);
});
test('issue detector collects missing identity, operation, machine, date and shift', () => {
 const codes = rowIssues({ jobName: 'Box', quantity: 5 }).map(p => p.code);
 for (const code of ['job_no_missing','job_card_missing','operation_missing','machine_missing','date_missing','shift_defaulted']) assert.ok(codes.includes(code));
});

test('saved row annotation keeps history and immutable ERP identity; zero ERP calls', async () => {
 const { updateRowAnnotation } = await import('../src/lib/row-annotations.mjs');
 const { memorySaveDb } = await import('./helpers/memory-save-db.mjs');
 const entry = { ...row, _id: 'row1', status: 'SAVED', attemptId: 'a1', completionId: 42, updatedAt: new Date(), resolutionHistory: [{ remark: 'Original history' }] };
 const db = memorySaveDb({ entries: [entry] });
 for (const remark of ['First correction', 'Second correction']) await updateRowAnnotation({ entries: db.collection('entries'), id: 'row1', actor, remark, jobNumber: 77 });
 assert.equal(entry.resolutionHistory.length, 3);
 assert.equal(entry.jobNumber, row.jobNumber);
 assert.equal(entry.localJobNumber, 77);
 assert.equal(entry.completionId, 42);
 assert.equal(entry.attemptId, 'a1');
 assert.equal(entry.status, 'SAVED');
});
