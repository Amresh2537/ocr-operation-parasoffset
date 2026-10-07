import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { groupExcess } from '../src/lib/group-excess.mjs';
import { erpGroupKey } from '../src/lib/erp-groups.mjs';
import { groupReviewSnapshot, groupIssueCodes } from '../src/lib/group-review.mjs';
import { rowIssues, stampResolutions } from '../src/lib/review-issues.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
const card = { cardKey: 'jc1182', jobCardNumber: 1182, jobName: 'Example Book', names: ['Example Book'], references: [] };
function setup() {
  const workDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  const rows = [10, 20].map((quantity, index) => ({ _id: new ObjectId(), fileName: 'printing.pdf', jobNumber: 1182, jobName: 'Example Book', jobCardNumber: 1182, jobCardKey: 'jc1182', quantity, selectedOperationId: 10 + index, actualMachineId: 7, sourceMachineName: 'CD-6LX', actualMachineName: 'CD-6LX', processType: 'PRINTING', operationName: 'PRINTING', unit: 'sheets', shift: 'Day', workDate, status: 'PENDING_REVIEW', reviewed: false, updatedAt: new Date('2026-10-05'), groupReviewHolds: [{ code: 'qty_over_pending', reason: 'Qty above pending' }] }));
  for (const row of rows) {
    const at = new Date();
    row.issueResolutions = stampResolutions(rowIssues(row, { card }).filter(issue => groupIssueCodes.has(issue.code)), [...groupIssueCodes].map(code => ({ code, confirmed: true, remark: 'Group source mapping checked' })), row, { id: 'reviewer' }, at);
    row.groupConfirmation = { reviewer: 'reviewer', at, snapshot: groupReviewSnapshot(row) };
    row.jobNumberMatchReview = { sourceJobNumber: 1182, jobCardNumber: 1182, jobCardKey: 'jc1182', confirmedBy: 'reviewer', confirmedAt: at };
  }
  const db = memorySaveDb({ entries: rows });
  const queued = [];
  const pending = new Map([[10, 5], [11, 0]]);
  const deps = { db, actor: 'reviewer', key: erpGroupKey(rows[0]), readOperation: async id => ({ code: 200, body: { operationKey: id, jobCardNumber: 1182, pendingQty: pending.get(id), workedQty: 100, completions: [] } }), assess: async source => ({ canonical: source, warnings: [], selectedCard: card }), queue: { enqueue: async (ids, options) => { queued.push({ ids, options }); return { results: ids.map(id => ({ id, status: 'QUEUED' })) }; } } };
  return { rows, queued, pending, deps };
}
const approval = row => ({ id: row.id, token: row.token, confirmed: true, overQuantityOverride: true, remark: 'Checked excess against original PDF' });

test('group excess shows each fresh excess including pending zero and queues only explicitly checked rows', async () => {
  const { rows, queued, deps } = setup();
  const preview = await groupExcess({ ...deps, action: 'preview' });
  assert.deepEqual(preview.results.map(row => [row.status, row.pendingQty, row.excessQty]), [['NEEDS_APPROVAL', 5, 5], ['NEEDS_APPROVAL', 0, 20]]);
  assert.equal(queued.length, 0);
  const result = await groupExcess({ ...deps, action: 'approve', approvals: [approval(preview.results[0])] });
  assert.equal(result.queued, 1);
  assert.equal(queued.length, 1);
  assert.equal(queued[0].options.overQuantityOverride, true);
  assert.ok(queued[0].options.warningConfirmationToken);
  assert.equal(queued[0].options.resolutionRemark, 'Checked excess against original PDF');
  assert.equal(rows[1].reviewed, false);
  assert.equal(rows[0].groupExcessApproval.pendingQty, 5);
});

for (const kind of ['pending_changed', 'no_flag', 'short_remark', 'row_changed', 'expired', 'wrong_actor']) test(`group excess rejects ${kind} without queuing`, async () => {
  const { rows, queued, pending, deps } = setup();
  const preview = await groupExcess({ ...deps, action: 'preview' });
  const input = approval(preview.results[0]);
  if (kind === 'pending_changed') pending.set(10, 0);
  if (kind === 'no_flag') input.overQuantityOverride = false;
  if (kind === 'short_remark') input.remark = 'short';
  if (kind === 'row_changed') rows[0].quantity++;
  if (kind === 'expired') rows[0].pendingSaveWarningIssuedAt = new Date(Date.now() - 300001);
  const result = await groupExcess({ ...deps, actor: kind === 'wrong_actor' ? 'other-reviewer' : deps.actor, action: 'approve', approvals: [input] });
  assert.equal(result.queued, 0, JSON.stringify(result));
  assert.equal(queued.length, 0);
});

test('group excess does not override date issues or unknown pending', async () => {
  const { rows, pending, deps, queued } = setup();
  rows[0].dateNeedsConfirmation = true;
  rows[0].groupConfirmation.snapshot = groupReviewSnapshot(rows[0]);
  pending.set(11, null);
  const result = await groupExcess({ ...deps, action: 'preview' });
  assert.ok(result.results.every(row => row.status === 'BLOCKED'));
  assert.match(result.results[0].reason, /date|Individual/);
  assert.match(result.results[1].reason, /pending is unverified/);
  assert.equal(queued.length, 0);
});

test('approved group excess reaches existing worker and readback; a later pending change blocks another row', async () => {
  const { applicationModule } = await import('./helpers/phase10-module-loader.mjs');
  const { createSaveQueue } = await import('../src/lib/save-queue.mjs');
  const { savedUserLabel } = await import('../src/lib/saved-user-display.mjs');
  const { createStepTimer, saveStageTimings } = await import('../src/lib/step-timing.mjs');
  const { rows, deps, pending } = setup();
  const completions = [], writes = [];
  const services = {
    savedUserLabel,
    database: async () => deps.db,
    requireErpSession: async () => ({ user: { userId: 'reviewer' } }),
    userNameForAudit: async () => 'Reviewer',
    assessCanonicalEntry: deps.assess,
    invalidatePdfErpMasterCache: () => {},
    createStepTimer: (flow, id) => createStepTimer(flow, id, () => {}), saveStageTimings,
    findSavedCompletion: async entry => completions.find(completion => completion.remarks.includes(entry.attemptId)) || null,
    erpRequest: async (method, path, payload) => {
      if (method === 'GET') return { ...(await deps.readOperation(Number(path.split('/').at(-1)))), body: { ...(await deps.readOperation(Number(path.split('/').at(-1)))).body, completions } };
      writes.push(payload);
      completions.push({ id: writes.length, operationId: payload.operationId, completedQty: payload.completedQty, workDate: payload.workDate, actualMachineId: payload.actualMachineId, remarks: payload.remarks });
      return { code: 201, excerpt: 'Mock accepted' };
    },
  };
  const overrides = new Set(['src/lib/mongodb.js', 'src/lib/erp.js', 'src/lib/erp-entry.js', 'src/lib/saved-user-display.mjs', 'src/lib/pdf-erp-cache.js', 'src/lib/step-timing.mjs']);
  const { saveApprovedEntry } = await applicationModule('src/lib/pdf-save.js', services, overrides);
  const queue = createSaveQueue({ db: deps.db, actor: 'reviewer', recordSkipped: async () => {}, save: (id, options) => saveApprovedEntry(id, options) });
  const previous = process.env.PDF_ERP_WRITE_MODE;
  process.env.PDF_ERP_WRITE_MODE = 'live'; // All ERP I/O is injected above.
  try {
    const preview = await groupExcess({ ...deps, queue, action: 'preview' });
    const result = await groupExcess({ ...deps, queue, action: 'approve', approvals: preview.results.map(approval) });
    assert.equal(result.queued, 2, JSON.stringify(result));
    pending.set(11, 1); // Fresh state changed after approval; old zero-pending consent is stale.
    await queue.drain();
    const snapshot = await queue.snapshot();
    assert.equal(snapshot.results.find(row => row.id === String(rows[0]._id)).status, 'SAVED');
    assert.equal(snapshot.results.find(row => row.id === String(rows[1]._id)).status, 'CONFIRMATION_REQUIRED');
    assert.equal(writes.length, 1);
    assert.equal(rows[0].overQuantity.override, true);
    assert.equal(rows[0].completionId, 1);
  } finally { if (previous === undefined) delete process.env.PDF_ERP_WRITE_MODE; else process.env.PDF_ERP_WRITE_MODE = previous; }
});
