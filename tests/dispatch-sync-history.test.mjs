import test from 'node:test';
import assert from 'node:assert/strict';
import { syncHistorySnapshot } from '../src/lib/dispatch-sync-history.mjs';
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

test('document history preserves received counts and identifies conflicts and identity review', () => {
  const records = ['NEW', 'MATCHED', 'IDENTITY_REVIEW', 'ITEM_REVIEW'].map((status, index) => ({ _id: index, at: new Date(now), status, newRows: 2, changedRows: 1, spreadsheetId: 'private', actor: { secret: true } }));
  records.push({ _id: 4, status: 'MATCHED', conflictRows: 1 });
  const { runs } = syncHistorySnapshot(worker, records, now);
  assert.deepEqual(runs.map(run => run.status), ['COMPLETED', 'COMPLETED', 'REVIEW_REQUIRED', 'REVIEW_REQUIRED', 'REVIEW_REQUIRED']);
  assert.equal(runs[0].newRows, 2);
  assert.equal(runs[0].changedRows, 1);
  assert.doesNotMatch(JSON.stringify(runs), /private|secret|spreadsheet/i);
});
