import { groupReviewToken } from '../src/lib/erp-groups.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { groupReviewBlock, groupReviewKey, groupReviewGroups, groupReviewSnapshot, groupConfirmationValid } from '../src/lib/group-review.mjs';
import { jobIdentityConflict, identityResolutionBlock } from '../src/lib/job-number-review.mjs';
import { unresolvedIssues, rowIssues } from '../src/lib/review-issues.mjs';
import { saveBlock } from '../src/lib/save-eligibility.mjs';
import { confirmedByName } from '../src/lib/review-issues.mjs';
import { updateRowAnnotation } from '../src/lib/row-annotations.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
let db;
const calls = [];
let duringAssessment;
const { POST } = await applicationModule('src/app/api/entries/group-review/route.js', {
  database: async () => db,
  requireErpSession: async () => ({ user: { userId: 'reviewer', name: 'Reviewer' } }),
  verifySelectedCard: async () => ({ cardKey: 'jc-306' }),
  assessCanonicalEntry: async (source, options) => {
    assert.equal(options.freshOperations, true);
    assert.equal(options.confirmJobNumberMatch, true);
    duringAssessment?.(source, options);
    if (jobIdentityConflict(source, { jobCardNumber: 306, cardKey: 'jc-306', jobName: 'Dinosaur World', names: ['Dinosaur World'], references: [] }) && !options.conflictResolutionNote) throw new Error('Needs resolution: PDF Job No. matches ERP JC but job name/party conflicts');
    return { canonical: { ...source, erpPendingQuantity: { operationId: 5405, pendingQty: 100 }, actualMachineName: 'AUTO LAMINATION', operationName: 'AUTO LAMINATION' }, selectedCard: { jobCardNumber: 306, cardKey: 'jc-306', jobName: 'Dinosaur World', names: ['Dinosaur World'], references: [] }, warnings: [] };
  },
  erpRequest: async (method, path) => { calls.push([method, path]); return { code: 200, body: { jobCardNumber: 306, pendingQty: 100, completions: [] } }; },
  errorResponse: error => Response.json({ error: error.message }, { status: 400 }),
}, new Set(['src/lib/mongodb.js', 'src/lib/erp.js', 'src/lib/erp-entry.js', 'src/lib/http.js']));
function setup(changes = {}) {
  calls.length = 0; duringAssessment = null;
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const rows = [10, 20, 30].map((quantity, index) => ({ _id: new ObjectId(), id: '', status: 'PENDING_REVIEW', fileName: 'post.pdf', jobNumber: 306, jobName: 'Dinosaur World', sourceMachineName: 'AUTO LAMINATION', processType: 'AUTO LAMINATION', shift: 'Day', workDate: date, quantity, page: index + 1, updatedAt: new Date('2026-10-01'), autoReadiness: { suggestedJobCardNumber: 306, suggestedJobCardKey: 'jc-306', suggestedOperationId: 5405, suggestedMachineId: 12 }, ...changes }));
  rows.forEach(row => row.id = String(row._id));
  db = memorySaveDb({ entries: rows });
  return rows;
}
function input(rows, changes = {}) {
  return { rows: rows.map(row => ({ id: row.id, snapshot: groupReviewSnapshot(row) })), jobCardNumber: 306, jobCardKey: 'jc-306', selectedOperationId: 5405, actualMachineId: 12, confirmed: true, jobNumberMatchConfirmed: true, confirmByName: false, remark: 'Checked group against source', ...changes };
}
const call = body => POST(new Request('http://mock/group-review', { method: 'POST', body: JSON.stringify(body) }));

test('three rows share one confirmation; editing one invalidates only that row', async () => {
  const rows = setup();
  assert.equal(groupReviewGroups(rows).size, 1);
  const response = await call(input(rows));
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.results.filter(row => row.status === 'MATCHED').length, 3, JSON.stringify(result));
  assert.ok(rows.every(groupConfirmationValid));
  assert.ok(rows.every(row => saveBlock(row) === null));
  rows[1].quantity = 21;
  assert.deepEqual(rows.map(groupConfirmationValid), [true, false, true]);
  assert.equal(saveBlock(rows[1]).reasonCode, 'group_confirmation_invalid');
  assert.equal(saveBlock(rows[0]), null);
  assert.equal(saveBlock(rows[2]), null);
  assert.ok(calls.every(([method]) => method === 'GET'));
});

test('remark editing invalidates only the edited row and puts it back into pending', async () => {
  const rows = setup(); await call(input(rows));
  await updateRowAnnotation({ entries: db.collection('entries'), id: rows[1]._id, actor: { id: 'reviewer' }, remark: 'Corrected source remark' });
  assert.deepEqual(rows.map(groupConfirmationValid), [true, false, true]);
  assert.equal(rows[1].status, 'PENDING_REVIEW');
});

test('JC change invalidates only its row', async () => {
  const rows = setup(); await call(input(rows)); rows[1].jobCardNumber = 307;
  assert.deepEqual(rows.map(groupConfirmationValid), [true, false, true]);
});

test('over-pending quantity, ambiguous date and duplicate remain separate holds', async () => {
  const rows = setup(); rows[0].quantity = 101; rows[1].dateNeedsConfirmation = true; rows[2].quantity = 101;
  const response = await call(input(rows)); const result = await response.json();
  assert.equal(response.status, 200);
  assert.ok(result.results[0].holds.some(hold => hold.code === 'qty_over_pending'));
  assert.ok(result.results[1].holds.some(hold => hold.code === 'date_odd'));
  assert.ok(result.results[2].holds.some(hold => hold.code === 'duplicate'));
  assert.ok(rows.every(row => row.status === 'PENDING_REVIEW' && !row.reviewed));
  assert.ok(rows.every(row => saveBlock(row)));
});

test('missing number requires Confirm by name but allows an optional short remark', async () => {
  let rows = setup({ jobNumber: null });
  let response = await call(input(rows));
  assert.ok((await response.json()).results.every(row => row.status === 'HELD'));
  rows = setup({ jobNumber: null });
  assert.ok((await (await call(input(rows, { confirmByName: true, remark: 'ok' }))).json()).results.every(row => row.status === 'MATCHED'));
  rows = setup({ jobNumber: null });
  response = await call(input(rows, { confirmByName: true }));
  assert.ok((await response.json()).results.every(row => row.status === 'MATCHED'));
  assert.ok(rows.every(row => confirmedByName(row, Date.now() + 10 * 60 * 1000)));
  rows[1].quantity++;
  assert.equal(confirmedByName(rows[1]), false);
});

test('different file, identity or suggested JC creates a different group', () => {
  const rows = setup();
  rows[1].fileName = 'another.pdf'; rows[2].autoReadiness = { ...rows[2].autoReadiness, suggestedJobCardNumber: 999 };
  assert.equal(groupReviewGroups(rows).size, 3);
});

test('concurrent edit cannot receive the old group approval', async () => {
  const rows = setup();
  duringAssessment = source => { if (source.quantity === 20) { rows[1].quantity = 22; rows[1].updatedAt = new Date(); } };
  const response = await call(input(rows));
  const result = await response.json();
  assert.deepEqual(result.results.map(row => row.status), ['MATCHED', 'HELD', 'MATCHED']);
  assert.equal(rows[1].groupConfirmation, undefined);
});

test('PDF job-number contradiction stays held even with group match confirmed', async () => {
  const rows = setup({ rawText: 'Job-999 Example' });
  const response = await call(input(rows));
  assert.ok((await response.json()).results.every(row => row.status === 'HELD'));
  assert.ok(rows.every(row => !row.groupConfirmation));
});


test('JC 1182 groups different job names by PDF number and suggested JC only', () => {
  const rows = setup({ jobNumber: 1182, autoReadiness: { suggestedJobCardNumber: 1182 } });
  rows[0].jobName = 'Clinical Case Discussions';
  rows[1].jobName = 'Naam match nahi';
  rows[2].jobName = '';
  rows[0].jobCardKey = 'selected-key';
  assert.equal(groupReviewGroups(rows).size, 1);
  assert.equal([...groupReviewGroups(rows).values()][0].length, 3);
  assert.deepEqual(JSON.parse(groupReviewKey(rows[0])).slice(1), [['number', 1182], 1182]);
});

test('missing number uses name; missing both creates no group', () => {
  const rows = setup({ jobNumber: null });
  rows[1].jobName = 'Another job';
  rows[2].jobName = '  ';
  assert.equal(groupReviewGroups(rows).size, 2);
  assert.equal(groupReviewKey(rows[2]), null);
  assert.equal(groupReviewBlock(rows[2]), 'Save is blocked: Job No and job name are missing');
});

test('largest pending group is listed first', () => {
  const rows = setup();
  rows[0].jobNumber = 1;
  assert.deepEqual([...groupReviewGroups(rows).values()].map(group => group.length), [2, 1]);
});

test('missing identity cannot receive group confirmation even with Confirm by name', async () => {
  const rows = setup({ jobNumber: null, jobName: '' });
  const response = await call(input(rows, { confirmByName: true }));
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.ok(result.results.every(row => row.status === 'HELD' && row.holds[0].reason.includes('Job No and job name are missing')));
  assert.ok(rows.every(row => !row.groupConfirmation && !row.reviewed));
  assert.equal(calls.length, 0);
});

test('missing and question-mark quantities never receive group confirmation', async () => {
  const rows = setup();
  rows[0].quantity = null;
  rows[1].quantity = '?';
  assert.ok(groupReviewBlock(rows[0]).includes('quantity'));
  assert.ok(groupReviewBlock(rows[1]).includes('quantity'));
  const response = await call(input(rows));
  const result = await response.json();
  assert.deepEqual(result.results.map(row => row.status), ['HELD', 'HELD', 'MATCHED']);
  assert.ok(result.results.slice(0, 2).every(row => row.holds[0].reason.includes('quantity')));
  assert.ok(rows.slice(0, 2).every(row => !row.groupConfirmation && !row.reviewed));
  assert.equal(calls.length, 1);
});


test('one group note resolves three conflicts; quantity edit invalidates only its row', async () => {
  const rows = setup({ jobName: 'Completely different printed title' });
  const note = 'Checked source: ERP title is abbreviated';
  duringAssessment = (_source, options) => assert.equal(options.conflictResolutionNote, note);
  const response = await call(input(rows, { conflictResolutionNote: note }));
  const result = await response.json();
  assert.deepEqual(result.results.map(row => row.status), ['MATCHED', 'MATCHED', 'MATCHED']);
  assert.ok(rows.every(row => row.jobIdentityResolution.note === note && row.jobIdentityResolution.resolvedBy === 'reviewer' && row.jobIdentityResolution.resolvedAt));
  assert.ok(rows.every(row => !identityResolutionBlock(row) && !saveBlock(row)));
  const later = Date.now() + 10 * 60 * 1000;
  assert.ok(rows.every(row => !unresolvedIssues(row, rowIssues(row).filter(issue => issue.code === 'job_identity_conflict'), later).length));
  rows[1].quantity++;
  assert.deepEqual(rows.map(row => Boolean(identityResolutionBlock(row))), [false, true, false]);
  assert.deepEqual(rows.map(groupConfirmationValid), [true, false, true]);
});

test('JC edit invalidates only its row conflict resolution', async () => {
  const rows = setup({ jobName: 'Completely different printed title' });
  await call(input(rows, { conflictResolutionNote: 'ERP title abbreviation checked' }));
  rows[1].jobCardNumber = 307;
  assert.deepEqual(rows.map(row => Boolean(identityResolutionBlock(row))), [false, true, false]);
});

test('note is optional for matching rows and applies only to actual conflicts', async () => {
  const rows = setup();
  rows[1].jobName = 'Completely different printed title';
  const result = await (await call(input(rows, { conflictResolutionNote: 'ERP title abbreviation checked' }))).json();
  assert.deepEqual(result.results.map(row => row.status), ['MATCHED', 'MATCHED', 'MATCHED']);
  assert.deepEqual(rows.map(row => Boolean(row.jobIdentityResolution)), [false, true, false]);
  assert.deepEqual(rows.map(row => row.issueResolutions.some(value => value.code === 'job_identity_conflict')), [false, true, false]);
});

test('blank and short group remarks allow explicit confirmation with labelled audit evidence', async () => {
  for (const note of ['', 'ok']) {
    const rows = setup({ jobName: 'Completely different printed title' });
    const response = await call(input(rows, { remark: note, conflictResolutionNote: note }));
    assert.equal(response.status, 200);
    assert.ok((await response.json()).results.every(row => row.status === 'MATCHED'));
    assert.ok(rows.every(row => !identityResolutionBlock(row) && !saveBlock(row)));
    assert.ok(rows.every(row => row.groupConfirmation.enteredRemark === note));
    assert.ok(rows.every(row => row.jobIdentityResolution.noteSource === (note ? 'reviewer' : 'group-confirmation')));
  }
});

test('omitted remarks stay optional but group confirmation is still required', async () => {
  const rows = setup({ jobName: 'Completely different printed title' });
  const body = input(rows); delete body.remark;
  assert.equal((await call({ ...body, confirmed: false })).status, 400);
  assert.equal((await call({ ...body, jobNumberMatchConfirmed: false })).status, 400);
  assert.ok((await (await call(body)).json()).results.every(row => row.status === 'MATCHED'));
});

test('group note preserves quantity, date and duplicate holds with prior row reference', async () => {
  const rows = setup({ jobName: 'Completely different printed title' });
  rows[0].quantity = 101;
  rows[1].dateNeedsConfirmation = true;
  rows[2].quantity = 101;
  const result = await (await call(input(rows, { conflictResolutionNote: 'ERP title abbreviation checked' }))).json();
  assert.ok(result.results[0].holds.some(hold => hold.code === 'qty_over_pending'));
  assert.ok(result.results[1].holds.some(hold => hold.code === 'date_odd'));
  assert.ok(result.results[2].holds.some(hold => hold.code === 'duplicate' && hold.reason.includes(String(rows[0]._id))));
  assert.ok(rows.every(row => saveBlock(row)));
});


test('compact group detail digest confirms current rows and rejects an edited row', async () => {
  const rows = setup();
  const body = input(rows);
  body.rows = rows.map(row => ({ id: row.id, snapshot: groupReviewToken(row) }));
  rows[1].quantity++;
  const result = await (await call(body)).json();
  assert.deepEqual(result.results.map(row => row.status), ['MATCHED', 'HELD', 'MATCHED']);
  assert.match(result.results[1].holds[0].reason, /Row edited since group opened/);
  assert.equal(rows[1].groupConfirmation, undefined);
});
