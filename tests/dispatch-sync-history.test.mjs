import test from 'node:test';
import assert from 'node:assert/strict';
import { syncHistorySnapshot, syncHistoryPipeline } from '../src/lib/dispatch-sync-history.mjs';
const now = Date.parse('2026-12-03T10:00:00Z');
const worker = { status: 'IDLE', heartbeatAt: new Date(now - 10000), intervalMs: 120000 };

test('automatic sync health distinguishes fresh, running, failed, review, stale and missing workers', () => {
  assert.equal(syncHistorySnapshot(null, [], now).syncHealth.status, 'WAITING');
  assert.equal(syncHistorySnapshot(worker, [], now).syncHealth.status, 'CONNECTED');
  assert.equal(syncHistorySnapshot({ ...worker, status: 'SYNCING' }, [], now).syncHealth.status, 'SYNCING');
  for (const change of [{ status: 'ERROR' }, { status: 'SOURCE_REVIEW' }, { heartbeatAt: new Date(now - 360001) }, { heartbeatAt: null }]) {
    assert.equal(syncHistorySnapshot({ ...worker, ...change }, [], now).syncHealth.status, 'ATTENTION');
  }
});

test('daily summaries expose counts and date ranges without source details', () => {
  const { runs } = syncHistorySnapshot(worker, [{ _id: '2026-12-03', documentsReceived: 112, fromDate: '2026-10-01', toDate: '2026-12-02', reviewCount: 2, spreadsheetId: 'private', actor: { secret: true } }], now);
  assert.deepEqual(runs[0], { id: '2026-12-03', receivedDate: '2026-12-03', documentsReceived: 112, fromDate: '2026-10-01', toDate: '2026-12-02', reviewCount: 2 });
  assert.doesNotMatch(JSON.stringify(runs), /private|secret|spreadsheet/i);
});

test('summary groups all receipts before limiting days and deduplicates documents in India time', () => {
  const pipeline = syncHistoryPipeline('source');
  assert.deepEqual(pipeline[0], { $match: { spreadsheetId: 'source' } });
  assert.equal(pipeline[2].$group._id.day.$dateToString.timezone, 'Asia/Kolkata');
  assert.deepEqual(pipeline[2].$group._id.source, { $ifNull: ['$sourceId', '$_id'] });
  assert.deepEqual(pipeline[3].$lookup.pipeline, [{ $project: { _id: 0, voucherDate: 1 } }]);
  assert.deepEqual(pipeline.at(-1), { $limit: 30 });
  assert.equal(pipeline.filter(stage => stage.$limit).length, 1);
});


test('health explains delayed workers and retains invalid vouchers separately from pending work', () => {
  const result = syncHistorySnapshot({ ...worker, status: 'SOURCE_REVIEW', summary: { remaining: 0, statuses: { SOURCE_INVALID: 5 } } }, [], now);
  assert.equal(result.syncHealth.reason, 'SOURCE_REVIEW');
  assert.equal(result.syncHealth.remaining, 0);
  assert.equal(result.syncHealth.invalidDocuments, 5);
  assert.equal(syncHistorySnapshot({ ...worker, status: 'SOURCE_REVIEW', heartbeatAt: new Date(now - 360001) }, [], now).syncHealth.reason, 'STALE');
});
