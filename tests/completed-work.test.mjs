import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { completedLabel, completedSummary, existingCompletion, isCompletedWork, needsWork, recordAlreadySaved, resolveCompletedRows } from '../src/lib/completed-work.mjs';
import { erpGroupKey, erpGroupList, groupRowView, enqueueConfirmedGroup } from '../src/lib/erp-groups.mjs';
import { mappingWorkflow } from '../src/lib/mapping-workflow.mjs';
import { saveBlock } from '../src/lib/save-eligibility.mjs';
import { liveReportRecords, reportRows, reportSummary, reportCsv } from '../src/lib/save-report.mjs';
import { latestSaveResults } from '../src/lib/save-result-view.mjs';
import { groupConfirmationValid, groupReviewGroups, groupReviewSnapshot } from '../src/lib/group-review.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

const fileId = new ObjectId();
const source = { _id: new ObjectId(), fileId, fileName: 'printing (6).pdf', page: 1, sourceRow: 'Page 1 Section C Row 1',
  jobNumber: 1182, jobCardNumber: 1182, selectedOperationId: 10, actualMachineId: 7,
  quantity: 4500, workDate: '2026-09-28', shift: 'Day', status: 'SAVED', completionId: 4731,
  savedAt: '2026-10-06T11:29:27.539Z', savedBy: 'mis-id', savedByDisplayName: 'MIS' };
const copy = changes => ({ ...source, _id: new ObjectId(), sourceRow: 'Page 1 Section C Row 2',
  status: 'MATCHED', reviewed: true, completionId: undefined, savedAt: undefined,
  savedBy: undefined, savedByDisplayName: undefined, ...changes });

test('stored MIS completion removes a historical blocked copy from pending work without another review', () => {
  const duplicate = copy({ duplicateBlockedReason: 'Already entered on 2026-10-06 by MIS', saveQueue: { status: 'BLOCKED' } });
  const [saved, resolved] = resolveCompletedRows([source, duplicate]);
  assert.equal(saved, source);
  assert.equal(resolved.status, 'ALREADY_SAVED');
  assert.equal(completedLabel(resolved), 'Already saved by MIS');
  assert.equal(needsWork(resolved), false);
  assert.equal(mappingWorkflow(resolved).action, null);
  assert.equal(saveBlock(resolved).reasonCode, 'already_saved_in_erp');
  assert.equal(completedSummary([saved, resolved]).count, 1);
  assert.equal(duplicate.status, 'MATCHED', 'Read-time reconciliation must not mutate audit records');
});

test('only exact verified date/shift/completion evidence closes work; uncertain attempts remain visible', () => {
  for (const changes of [{ shift: 'Night' }, { workDate: '2026-09-29' }, { quantity: 4501 }, { selectedOperationId: 11 },
    { attemptId: 'uncertain', status: 'VERIFICATION_REQUIRED' }, { saveQueue: { status: 'RUNNING' } }]) {
    const row = copy(changes);
    assert.equal(resolveCompletedRows([row], [source])[0], row);
    assert.equal(needsWork(row), true);
  }
  const candidate = copy();
  for (const completion of [{ id: 4731, completedQty: 4500, workDate: candidate.workDate },
    { id: 4731, completedQty: 4500, remarks: 'Shift: Day' }, { ...source, status: 'MATCHED', completionId: undefined }]) {
    assert.equal(existingCompletion(candidate, completion), null);
  }
  const reference = existingCompletion(candidate, { id: 4731, completedQty: 4500, workDate: candidate.workDate,
    remarks: 'Shift: Day', createdByName: 'MIS', createdAt: source.savedAt });
  assert.equal(reference.completionId, 4731); assert.equal(reference.savedByDisplayName, 'MIS');
  assert.equal(isCompletedWork({ ...source, completionId: undefined }), false);
});

test('persisting an existing completion preserves original saver and never creates a new write intent', async () => {
  const row = copy();
  const db = memorySaveDb({ entries: [row, source] });
  const result = await recordAlreadySaved(db, row, row, source);
  assert.equal(result.status, 'ALREADY_SAVED'); assert.equal(result.message, 'Already saved by MIS');
  assert.equal(row.attemptId, undefined); assert.equal(row.savedBy, undefined);
  assert.equal(row.existingCompletion.savedBy, 'mis-id');
  assert.equal(row.existingCompletion.savedAt, source.savedAt);
  assert.equal(row.events[0].status, 'ALREADY_SAVED');
  assert.equal(db.state.production_save_attempts, undefined);
});

test('a concurrent edit prevents archiving against stale completion evidence', async () => {
  const stale = copy({ updatedAt: new Date('2026-10-06') });
  const current = { ...stale, updatedAt: new Date('2026-10-07') };
  const db = memorySaveDb({ entries: [current] });
  await assert.rejects(recordAlreadySaved(db, stale, stale, source), error => error.status === 409);
  assert.equal(current.status, 'MATCHED');
});

test('group counts distinguish pending rows and retained completed groups with a compact MIS summary', () => {
  const pending = copy({ quantity: 100 });
  const group = erpGroupList([source, copy(), pending])[0];
  assert.equal(group.pending, 1); assert.equal(group.saved, 2);
  assert.equal(group.completed.count, 1); assert.deepEqual(group.completed.authors, ['MIS']);
  assert.equal(erpGroupList([source, copy()]).length, 1);
  assert.equal(erpGroupList([source, copy()])[0].pending, 0);
  assert.equal(erpGroupList([source, copy()])[0].status, 'Saved');
});

test('Save Report and CSV show one completion with both PDF source references', () => {
  const duplicate = copy({ fileName: 'register-copy.pdf' });
  const records = liveReportRecords(resolveCompletedRows([source, duplicate]));
  assert.equal(records.length, 1); assert.equal(records[0].completionId, 4731);
  assert.equal(records[0].savedByDisplayName, 'MIS');
  assert.equal(records[0].linkedSources.length, 2);
  assert.equal(reportSummary(records).saved, 1);
  assert.equal(reportRows(records, { file: 'register-copy.pdf' }).length, 1);
  assert.equal(reportCsv(records, { liveOnly: true }).split('\r\n').filter(Boolean).length, 2);
  assert.equal(records[0].savedAt, source.savedAt);
});

test('current completed evidence overrides old queue warnings, preventing repeat confirmation popups', () => {
  const [row] = resolveCompletedRows([copy({ id: 'copy', saveQueue: { jobId: 'job', status: 'BLOCKED' } })], [source]);
  const results = latestSaveResults([{ id: 'copy', jobId: 'job', status: 'CONFIRMATION_REQUIRED' }], [row]);
  assert.equal(results[0].status, 'ALREADY_SAVED'); assert.equal(results[0].completionId, 4731);
});

test('a confirmed group held for individual issues does not request the same group review again', () => {
  const pending = copy({ status: 'PENDING_REVIEW', quantity: 100 });
  pending.groupConfirmation = { reviewer: 'reviewer', at: new Date(), snapshot: groupReviewSnapshot(pending) };
  assert.equal(groupConfirmationValid(pending), true);
  assert.equal(groupReviewGroups([pending]).size, 0);
  assert.equal(needsWork(pending), true, 'Individual issues must remain actionable');
});
test('an individually approved mapping can be saved from By group without another group confirmation', async () => {
  const approved = copy({ quantity: 100, jobNumber: 1170, processType: 'PRINTING' });
  const view = groupRowView(approved);
  assert.equal(view.groupMappingConfirmed, true);
  assert.equal(view.submitEligible, true);
  const db = memorySaveDb({ entries: [approved] });
  let queued;
  await enqueueConfirmedGroup({ db, key: erpGroupKey(approved), queue: { enqueue: async ids => { queued = ids; return { queued: ids.length, results: [] }; } } });
  assert.deepEqual(queued, [String(approved._id)]);
});

let db;
const { GET } = await applicationModule('src/app/api/entries/groups/route.js', {
  database: async () => db, requireErpSession: async () => ({ user: { userId: 'reviewer' } }),
  errorResponse: error => Response.json({ error: error.message }, { status: 400 }),
}, new Set(['src/lib/mongodb.js', 'src/lib/erp.js', 'src/lib/http.js']));
test('group API delivers only pending detail rows and the existing MIS completion summary', async () => {
  const pending = copy({ quantity: 100 });
  db = memorySaveDb({ entries: [source, copy(), pending] });
  const key = erpGroupKey(pending);
  const response = await GET(new Request(`https://desk.test/api/entries/groups?key=${encodeURIComponent(key)}`));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.rows.length, 1); assert.equal(body.rows[0].id, String(pending._id));
  assert.deepEqual(body.completed.authors, ['MIS']); assert.equal(body.completed.count, 1);
});
test('opening a stale duplicate row resolves its saved state instead of asking for another review', async () => {
  const duplicate = copy();
  db = memorySaveDb({ entries: [source, duplicate] });
  const body = await (await GET(new Request(`https://desk.test/api/entries/groups?rowId=${duplicate._id}`))).json();
  assert.equal(body.row.status, 'ALREADY_SAVED');
  assert.equal(completedLabel(body.row), 'Already saved by MIS');
  assert.equal(duplicate.status, 'ALREADY_SAVED');
  assert.equal(duplicate.events.length, 1);
  await GET(new Request(`https://desk.test/api/entries/groups?rowId=${duplicate._id}`));
  assert.equal(duplicate.events.length, 1, 'Repeated reads must not append duplicate completion events');
});

test('completed groups remain visible with no pending work and preserve verified saved history', async () => {
  db = memorySaveDb({ entries: [source, copy()] });
  const response = await GET(new Request('https://desk.test/api/entries/groups'));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.groups.length, 1);
  assert.equal(body.groups[0].pending, 0);
  assert.equal(body.groups[0].status, 'Saved');
  assert.equal(body.groups[0].saved, 2);
  assert.equal(body.completed.count, 1);
  assert.deepEqual(body.completed.authors, ['MIS']);
  assert.equal(body.completed.records[0].completionId, 4731);
  assert.equal(db.state.entries[1].status, 'ALREADY_SAVED', 'Group listing persists the completed duplicate');
});
