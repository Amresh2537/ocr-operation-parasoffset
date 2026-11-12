// Counts and sync metadata only. No index setup, ERP calls or database writes.
import { MongoClient } from 'mongodb';
import { setTimeout as pause } from 'node:timers/promises';

for (const file of ['.env.local', '.env']) {
  try { process.loadEnvFile(file); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}
const client = new MongoClient(process.env.MONGODB_URI, {
  maxPoolSize: 2, serverSelectionTimeoutMS: 10000, connectTimeoutMS: 10000, socketTimeoutMS: 20000,
});
const secrets = ['MONGODB_URI', 'TALLY_BRIDGE_TOKEN', 'ERP_AUTH_SERVICE_KEY', 'ERP_DISPATCH_API_KEY', 'ERP_SCHEDULE_API_KEY']
  .map(key => process.env[key]).filter(Boolean);
const clean = value => {
  let result = String(value || '');
  for (const secret of secrets) result = result.split(secret).join('[redacted]');
  return result.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]').replace(/mongodb(?:\+srv)?:\/\/\S+/gi, '[redacted database URI]');
};
try {
  await client.connect();
  const db = client.db(process.env.MONGODB_DB || 'paras_pdf_extraction');
  const snapshot = async () => ({
    at: new Date().toISOString(),
    documents: await db.collection('dispatch_documents').countDocuments({}, { maxTimeMS: 10000 }),
    activeLines: await db.collection('dispatch_lines').countDocuments({ sourcePresent: true }, { maxTimeMS: 10000 }),
    latestReceipt: (await db.collection('dispatch_documents').findOne({}, {
      projection: { _id: 0, sourceUpdatedAt: 1 }, sort: { sourceUpdatedAt: -1 }, maxTimeMS: 10000,
    }))?.sourceUpdatedAt || null,
  });
  const first = await snapshot();
  const types = await db.collection('dispatch_documents').aggregate([
    { $group: { _id: '$voucherTypeName', vouchers: { $sum: 1 }, oldestVoucherDate: { $min: '$voucherDate' }, latestVoucherDate: { $max: '$voucherDate' } } },
    { $sort: { vouchers: -1 } },
  ], { maxTimeMS: 10000 }).toArray();
  const states = await db.collection('dispatch_lines').aggregate([
    { $match: { sourcePresent: true } }, { $group: { _id: '$processingState', count: { $sum: 1 } } },
  ], { maxTimeMS: 10000 }).toArray();
  const connections = await db.collection('dispatch_settings').find({ _id: /^tally:/ }, {
    projection: { _id: 0, bridgeId: 1, bridgeHealth: 1, lastAttemptAt: 1, lastSuccessfulSyncAt: 1, lastReconciliationAt: 1, lastBridgeError: 1, consecutiveFailures: 1, watermark: 1, localWatermark: 1, updatedAt: 1 }, maxTimeMS: 10000,
  }).sort({ updatedAt: -1 }).limit(5).toArray();
  const runs = await db.collection('dispatch_sync_runs').find({}, {
    projection: { _id: 0, bridgeId: 1, status: 1, syncMode: 1, reportOnly: 1, startedAt: 1, completedAt: 1, documentsRecorded: 1, linesRecorded: 1, alreadyKnownDocuments: 1, staleDocuments: 1, error: 1 }, maxTimeMS: 10000,
  }).sort({ startedAt: -1 }).limit(4).toArray();
  const heartbeat = await db.collection('dispatch_bridge_heartbeats').findOne({}, {
    projection: { _id: 0, status: 1, attemptedAt: 1, successfulAt: 1, receivedAt: 1, consecutiveFailures: 1, error: 1, watermark: 1 }, sort: { receivedAt: -1 }, maxTimeMS: 10000,
  });
  const commands = await db.collection('dispatch_sync_commands').find({}, {
    projection: { _id: 0, mode: 1, status: 1, requestedAt: 1, completedAt: 1, error: 1 }, maxTimeMS: 10000,
  }).sort({ requestedAt: -1 }).limit(2).toArray();
  await pause(15000);
  const second = await snapshot();
  console.log(JSON.stringify({
    checkedAtIST: new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'medium' }).format(new Date()),
    first, second, newVouchersDuringCheck: second.documents - first.documents,
    newLinesDuringCheck: second.activeLines - first.activeLines,
    types, states, connections: connections.map(item => ({ ...item, lastBridgeError: clean(item.lastBridgeError) })),
    runs: runs.map(item => ({ ...item, error: clean(item.error) })),
    heartbeat: heartbeat ? { ...heartbeat, error: clean(heartbeat.error) } : null,
    commands: commands.map(item => ({ ...item, error: clean(item.error) })),
    totalTallyVouchers: null, note: 'The bridge schema does not send the complete Tally index count; exact not-yet-uploaded total cannot be derived from received batches.',
  }, null, 2));
} catch (error) {
  console.log(JSON.stringify({ failure: { name: error.name, code: error.code || null } }));
  process.exitCode = 1;
} finally { await client.close(); }
