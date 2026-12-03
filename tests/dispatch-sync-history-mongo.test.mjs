import test from 'node:test';
import assert from 'node:assert/strict';
import { syncHistoryPipeline } from '../src/lib/dispatch-sync-history.mjs';

// Opt-in read-only check: MongoDB evaluates synthetic receipts without inserting
// fixtures or changing application records. Historical metadata lookups use IDs
// reserved for this fixture, so customer payloads are never returned.
test('Mongo summary handles repeated updates, resolved reviews, India midnight and more than 25 documents', { skip: process.env.DISPATCH_HISTORY_MONGO_TEST !== '1', timeout: 25000 }, async () => {
  await import('../scripts/lib/server-runtime.mjs');
  const { MongoClient } = await import('mongodb');
  const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 1, serverSelectionTimeoutMS: 10000 });
  const source = 'codex-sync-history-test-only';
  const record = (id, sourceId, at, voucherDate, status = 'NEW', conflictRows = 0) => ({ _id: id, sourceId, spreadsheetId: source, at: new Date(at), voucherDate, status, conflictRows });
  const records = [
    record(1, 'fixture-a', '2026-12-02T18:31:00Z', '2026-11-01', 'ITEM_REVIEW', 1),
    record(2, 'fixture-a', '2026-12-03T05:00:00Z', '2026-12-01', 'MATCHED'),
    record(3, 'fixture-b', '2026-12-02T18:29:00Z', '2026-11-26'),
    record(4, 'fixture-c', '2026-12-03T05:10:00Z', '2026-11-27', 'IDENTITY_REVIEW'),
    ...Array.from({ length: 35 }, (_, index) => record(10 + index, `fixture-extra-${index}`, '2026-12-03T06:00:00Z', '2026-12-03')),
    { ...record(100, 'fixture-other-source', '2026-12-03T07:00:00Z', '2026-12-03'), spreadsheetId: 'other-source' },
  ];
  try {
    await client.connect();
    const rows = await client.db(process.env.MONGODB_DB).aggregate([{ $documents: records }, ...syncHistoryPipeline(source)], { maxTimeMS: 8000 }).toArray();
    assert.deepEqual(rows, [
      { _id: '2026-12-03', documentsReceived: 37, fromDate: '2026-11-27', toDate: '2026-12-03', reviewCount: 1 },
      { _id: '2026-12-02', documentsReceived: 1, fromDate: '2026-11-26', toDate: '2026-11-26', reviewCount: 0 },
    ]);
  } finally { await client.close(); }
});
