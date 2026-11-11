// Inspect real source sync evidence and measure status reads. No remote writes.
import { MongoClient } from 'mongodb';
import { performance } from 'node:perf_hooks';
import { writeFile } from 'node:fs/promises';
process.loadEnvFile('.env.local');
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 3, serverSelectionTimeoutMS: 15000, socketTimeoutMS: 30000 });
const report = { checkedAt: new Date().toISOString(), readOnly: true, timings: [] };
async function measure(label, work) {
  const start = performance.now();
  const result = await work();
  report.timings.push({ label, ms: Math.round(performance.now() - start), bytes: Buffer.byteLength(JSON.stringify(result)) });
  return result;
}
try {
  await measure('mongoConnect', () => client.connect().then(() => true));
  const db = client.db(process.env.MONGODB_DB || 'paras_pdf_extraction');
  report.connections = await db.collection('dispatch_settings').find({ _id: /^tally:/ }, {
    projection: { bridgeId: 1, companyKey: 1, bridgeHealth: 1, lastAttemptAt: 1, lastSuccessfulSyncAt: 1, lastBridgeError: 1, updatedAt: 1 }, maxTimeMS: 10000,
  }).toArray();
  report.commands = await db.collection('dispatch_sync_commands').find({}, {
    projection: { commandId: 1, bridgeId: 1, mode: 1, status: 1, requestedAt: 1, claimedAt: 1, completedAt: 1, error: 1 }, maxTimeMS: 10000,
  }).sort({ requestedAt: -1 }).limit(10).toArray();
  report.syncRuns = await db.collection('dispatch_sync_runs').find({}, {
    projection: { syncId: 1, bridgeId: 1, syncMode: 1, reportOnly: 1, status: 1, startedAt: 1, completedAt: 1, documentsRecorded: 1, linesRecorded: 1, alreadyKnownDocuments: 1, error: 1 }, maxTimeMS: 10000,
  }).sort({ startedAt: -1 }).limit(100).toArray();
  report.liveHistoryOverlaps = [];
  for (const live of report.syncRuns.filter(run => run.syncMode === 'LIVE')) {
    for (const history of report.syncRuns.filter(run => ['BACKFILL', 'RECONCILIATION'].includes(run.syncMode))) {
      if (live.bridgeId === history.bridgeId && live.completedAt && history.completedAt
        && new Date(live.startedAt) < new Date(history.completedAt) && new Date(history.startedAt) < new Date(live.completedAt)) {
        report.liveHistoryOverlaps.push({ live: live.syncId, history: history.syncId });
      }
    }
  }
  const key = (await db.collection('dispatch_push_runs').findOne({}, { projection: { _id: 1 } }))?._id;
  if (key) {
    const old = await measure('fullWorkerStatus', () => db.collection('dispatch_push_runs').findOne({ _id: key }));
    report.workerQueueLength = old.queue?.length;
    await measure('compactWorkerStatus', () => db.collection('dispatch_push_runs').findOne({ _id: key }, {
      projection: { runId: 1, status: 1, cursor: 1, totals: 1, startedAt: 1, updatedAt: 1, lastResult: 1, 'actor.userId': 1,
        queueLength: { $size: { $ifNull: ['$queue', []] } },
        nextType: { $arrayElemAt: ['$queue.voucherTypeName', '$cursor'] } },
    }));
  }
  report.states = await db.collection('dispatch_lines').aggregate([{ $match: { sourcePresent: true, voucherDate: { $gte: '2026-04-01' } } },
    { $group: { _id: '$processingState', count: { $sum: 1 } } }], { maxTimeMS: 10000 }).toArray();
  const times = report.syncRuns.filter(run => run.completedAt).map(run => ({ mode: run.syncMode,
    ms: new Date(run.completedAt) - new Date(run.startedAt), documents: run.documentsRecorded, lines: run.linesRecorded }));
  report.recentSyncDurations = times.slice(0, 10);
  await writeFile('reports/dispatch-pending-verification-2026-11-11.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally { await client.close(); }
