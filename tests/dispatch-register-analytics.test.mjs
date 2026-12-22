import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchRegisterCountsPipeline, dispatchRegisterAnalytics, dispatchRecordedFilter, dispatchRecordedAnalytics } from '../src/lib/dispatch-register-analytics.mjs';
import { dispatchListQuery } from '../src/lib/dispatch-entry-list.mjs';
import { dispatchMcpSourceCounts } from '../src/lib/dispatch-mcp-summary.mjs';

test('charge lines remain in source totals but never inflate pending or remaining work', () => {
  const counts = [{ _id: 'POSTED', count: 1 }, { _id: 'REVIEW_REQUIRED', count: 3, held: 1, chargeCount: 2 }];
  assert.equal(dispatchRegisterAnalytics(counts).total, 4);
  assert.equal(dispatchRegisterAnalytics(counts).remaining, 0);
  assert.equal(dispatchMcpSourceCounts(counts).pending, 1);
  assert.equal(dispatchMcpSourceCounts(counts).blocked, 1);
  assert.equal(dispatchMcpSourceCounts([{ _id: 'ERROR', count: 2, chargeCount: 2 }]).failed, 0);
  assert.ok(dispatchRegisterCountsPipeline({})[2].$group.chargeCount);
});

test('analytics count item lines once and separate held categories from completed and remaining', () => {
  const analytics = dispatchRegisterAnalytics([
    { _id: 'REVIEW_REQUIRED', count: 25, tallyMissing: 10, erpHeld: 8, held: 25 },
    { _id: 'VERIFICATION_REQUIRED', count: 2, erpHeld: 2, held: 2 },
    { _id: 'POSTED', count: 6 }, { _id: 'ALREADY_RECORDED', count: 4 },
    { _id: 'UNPROCESSED', count: 3 },
  ]);
  assert.deepEqual(analytics, { total: 40, held: 27, tallyMissing: 10, erpHeld: 10, otherHeld: 7, completed: 10, remaining: 3 });
  assert.equal(analytics.tallyMissing + analytics.erpHeld + analytics.otherHeld + analytics.completed + analytics.remaining, analytics.total);
});

test('empty filtered scope returns real zero counts', () => {
  assert.deepEqual(dispatchRegisterAnalytics([]), { total: 0, held: 0, tallyMissing: 0, erpHeld: 0, otherHeld: 0, completed: 0, remaining: 0 });
});

test('analytics share every register filter and never apply page limits', () => {
  const { filter } = dispatchListQuery(new URLSearchParams({ view: 'review', hold: 'ERP_HELD', client: 'Buyer', from: '2026-10-01', to: '2026-10-31', page: '7' }));
  const pipeline = dispatchRegisterCountsPipeline(filter);
  assert.deepEqual(pipeline[0], { $match: filter });
  assert.ok(!pipeline.some(stage => stage.$skip || stage.$limit));
  assert.ok(pipeline[1].$project.erpHeld);
  assert.ok(pipeline[2].$group.held);
});

test('recorded context retains business filters while including completed rows in pending/held view', () => {
  const filter = dispatchRecordedFilter(new URLSearchParams({ view: 'review', state: 'ERROR', hold: 'ERP_HELD', client: 'Buyer', job: '1371', from: '2026-10-01', to: '2026-10-31' }));
  assert.deepEqual(filter, dispatchListQuery(new URLSearchParams({ state: 'COMPLETED', client: 'Buyer', job: '1371', from: '2026-10-01', to: '2026-10-31' })).filter);
  assert.deepEqual(dispatchRecordedAnalytics([{ _id: 'POSTED', count: 8 }, { _id: 'ALREADY_RECORDED', count: 642 }]), { posted: 8, alreadyRecorded: 642 });
  assert.deepEqual(dispatchRecordedAnalytics([]), { posted: 0, alreadyRecorded: 0 });
});

test('recorded overview preserves every selected buyer', () => {
  const params = new URLSearchParams('view=review&state=ERROR&party=VEE+PEE+CREATIONS+PVT+LTD&party=Other+buyer');
  const filter = dispatchRecordedFilter(params);
  assert.deepEqual(filter.$and.find(clause => clause.partyName), { partyName: { $in: ['VEE PEE CREATIONS PVT LTD', 'Other buyer'] } });
});

test('hiding successful register rows does not hide the recorded overview counts', () => {
  const scope = { client: 'Buyer', from: '2026-10-01', to: '2026-10-31' };
  const expected = dispatchRecordedFilter(new URLSearchParams(scope));
  for (const showSuccessful of ['0', '1']) {
    assert.deepEqual(dispatchRecordedFilter(new URLSearchParams({ ...scope, showSuccessful })), expected);
  }
});
