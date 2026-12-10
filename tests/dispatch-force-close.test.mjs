import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { canForceCloseDispatchRow, forceClosureDetails } from '../src/lib/dispatch-force-close.mjs';
import { dispatchListQuery, dispatchPendingReason, dispatchStateMatches, dispatchTextMatches } from '../src/lib/dispatch-entry-list.mjs';
import { needsDispatchReview } from '../src/lib/dispatch-pipeline.mjs';
import { dispatchPostingStatus } from '../src/lib/dispatch-posting-status.mjs';
import { protectedJsonRow } from '../src/lib/dispatch-json-import.mjs';
import { protectedSheetRow } from '../src/lib/tally-sheet-sync.mjs';

const actor = { type: 'user', userId: 'reviewer', displayName: 'Reviewer' };
const input = { version: 2, comment: ' Already submitted against challan 123 / JC 456. ' };
const row = { _id: new ObjectId(), companyKey: 'paras', voucherGuid: 'v1', processingState: 'REVIEW_REQUIRED', version: 2, sourcePresent: true };
const audits = [];
const processing = await applicationModule('src/lib/dispatch-processing.js', {
  appendDispatchAudit: async (_db, line, audit) => audits.push({ line, audit }),
}, new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));
const setup = () => memorySaveDb({ dispatch_lines: [{ ...row }], dispatch_documents: [{ companyKey: 'paras', voucherGuid: 'v1' }] });

test('force close requires a comment, current version, user and an entry without a write attempt', () => {
  assert.equal(forceClosureDetails(row, input, actor).comment, input.comment.trim());
  for (const comment of ['', '   ', 'x'.repeat(1001), null]) assert.throws(() => forceClosureDetails(row, { ...input, comment }, actor), /comment/);
  assert.throws(() => forceClosureDetails(row, input, { type: 'system' }), /Sign in/);
  assert.throws(() => forceClosureDetails(row, { ...input, version: 1 }, actor), /changed/);
  for (const processingState of ['POSTED', 'POSTING', 'VERIFICATION_REQUIRED', 'FORCE_CLOSED', 'SOURCE_CHANGED_AFTER_POST'])
    assert.throws(() => forceClosureDetails({ ...row, processingState }, input, actor), /locked/);
  for (const extra of [{ attemptId: 'previous' }, { erpTransactionId: 123 }]) assert.throws(() => forceClosureDetails({ ...row, ...extra }, input, actor), /ERP write/);
});

test('the displayed close option uses the same write-attempt eligibility as the server', () => {
  assert.equal(canForceCloseDispatchRow(row), true);
  assert.equal(canForceCloseDispatchRow(null), false);
  for (const extra of [{ attemptId: 'previous-attempt' }, { erpTransactionId: 123 }, { processingState: 'POSTING' }, { processingState: 'FORCE_CLOSED' }]) {
    assert.equal(canForceCloseDispatchRow({ ...row, ...extra }), false);
    assert.throws(() => forceClosureDetails({ ...row, ...extra }, input, actor), /locked|ERP write/);
  }
});

test('closure persists remarks and actor, audits the decision, releases the lease and prevents further posting', async () => {
  const db = setup();
  const closed = await processing.forceCloseDispatchLine(db, row._id, input, actor);
  assert.equal(closed.processingState, 'FORCE_CLOSED');
  assert.equal(db.state.dispatch_lines[0].forceClosure.comment, input.comment.trim());
  assert.equal(closed.forceClosure.by.userId, actor.userId);
  assert.ok(closed.forceClosure.at instanceof Date);
  assert.equal(closed.version, 3);
  assert.equal(closed.erpTransactionId, undefined);
  assert.equal(db.state.dispatch_documents[0].writeLock, undefined);
  assert.equal(audits.at(-1).audit.resolved, true);
  assert.match(audits.at(-1).audit.message, /challan 123/);
  assert.equal((await processing.evaluateDispatchLine(db, row._id)).processingState, 'FORCE_CLOSED');
  await assert.rejects(processing.submitManualDispatchLine(db, row._id, { version: 3 }, actor), /force closed/);
});

test('an active voucher writer blocks closure without changing the line', async () => {
  const db = setup();
  db.state.dispatch_documents[0].writeLock = { attemptId: 'writer', expiresAt: new Date(Date.now() + 60_000) };
  await assert.rejects(processing.forceCloseDispatchLine(db, row._id, input, actor), /being processed/);
  assert.equal(db.state.dispatch_lines[0].processingState, 'REVIEW_REQUIRED');
});

test('HTTP closure requires access, login and a nonblank comment and bypasses ERP correction preparation', async () => {
  let access = true, loggedIn = true, calls = 0;
  const { POST } = await applicationModule('src/app/api/dispatch/lines/[id]/route.js', {
    canAccessDispatch: async () => access,
    erpSession: async () => loggedIn ? { user: { userId: 'reviewer' } } : null,
    database: async () => ({}),
    prepareReviewedInvoiceBilling: async () => assert.fail('Closing must not prepare ERP values'),
    forceCloseDispatchLine: async (_db, _id, input, actor) => {
      calls++;
      return { ...row, processingState: 'FORCE_CLOSED', version: 3, forceClosure: forceClosureDetails(row, input, actor) };
    },
    errorResponse: error => Response.json({ error: error.message }, { status: error.status || 400 }),
  }, new Set(['src/lib/mongodb.js', 'src/lib/mode.js', 'src/lib/erp.js', 'src/lib/http.js', 'src/lib/dispatch-processing.js', 'src/lib/dispatch-invoice-billing.js']));
  const send = comment => POST(new Request('http://test/line', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'force_close', version: 2, comment }) }), { params: Promise.resolve({ id: String(row._id) }) });
  access = false; assert.equal((await send(input.comment)).status, 403);
  access = true; loggedIn = false; assert.equal((await send(input.comment)).status, 401);
  loggedIn = true; assert.equal((await send('   ')).status, 400);
  assert.equal(calls, 0);
  const response = await send(input.comment);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.forceClosure.comment, input.comment.trim());
  assert.equal(body.forceClosure.by.userId, 'reviewer');
  assert.equal(body.erpTransactionId, null);
  assert.equal(calls, 1);
});

test('closed entries appear in Posted with searchable remarks and stay protected from source imports', () => {
  const closed = { ...row, processingState: 'FORCE_CLOSED', forceClosure: forceClosureDetails(row, input, actor) };
  assert.equal(dispatchStateMatches(closed, 'PENDING'), false);
  assert.equal(dispatchStateMatches(closed, 'COMPLETED'), true);
  assert.equal(dispatchStateMatches(closed, 'POSTED'), true);
  assert.equal(needsDispatchReview(closed), false);
  assert.match(dispatchPendingReason(closed), /challan 123/);
  assert.equal(dispatchTextMatches(closed, 'challan 123'), true);
  assert.equal(dispatchPostingStatus(closed).state, 'FORCE_CLOSED');
  assert.equal(protectedJsonRow(closed), true);
  assert.equal(protectedSheetRow(closed), true);
  assert.deepEqual(dispatchListQuery(new URLSearchParams('state=POSTED&showSuccessful=1')).filter.$and.find(clause => clause.processingState?.$in?.length === 2), { processingState: { $in: ['POSTED', 'FORCE_CLOSED'] } });
});
