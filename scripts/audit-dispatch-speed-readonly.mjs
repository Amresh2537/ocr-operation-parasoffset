import { performance } from 'node:perf_hooks';
import { MongoClient } from 'mongodb';
import { dispatchProgressFrom } from '../src/lib/dispatch-progress.mjs';

// Read-only: no ingestion, queue steps, ERP writes or database changes.
const report = { checkedAt: new Date().toISOString(), documentsFrom: dispatchProgressFrom, readOnly: true, measurements: {} };
async function measure(name, action) {
  const started = performance.now();
  try { report.measurements[name] = { ...await action(), elapsedMs: Math.round(performance.now() - started) }; }
  catch (error) { report.measurements[name] = { available: false, errorType: error.name, elapsedMs: Math.round(performance.now() - started) }; }
}
if (process.env.MONGODB_URI) {
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000, connectTimeoutMS: 10000 });
  await measure('mongoConnection', async () => { await client.connect(); return { available: true }; });
  if (report.measurements.mongoConnection.available) {
    const db = client.db(process.env.MONGODB_DB || 'paras_pdf_extraction');
    await measure('aprilDocuments', async () => ({ count: await db.collection('dispatch_documents').countDocuments({ voucherDate: { $gte: dispatchProgressFrom } }, { maxTimeMS: 10000 }) }));
    await measure('aprilLines', async () => ({ count: await db.collection('dispatch_lines').countDocuments({ voucherDate: { $gte: dispatchProgressFrom }, sourcePresent: true }, { maxTimeMS: 10000 }) }));
    await measure('registerPage', async () => {
      const plan = await db.collection('dispatch_lines').find({ voucherDate: { $gte: dispatchProgressFrom }, sourcePresent: true }, { projection: { _id: 1 }, maxTimeMS: 10000 })
        .collation({ locale: 'en', numericOrdering: true }).sort({ voucherDate: -1, companyKey: 1, voucherTypeName: 1, voucherNumber: 1, voucherGuid: 1, sourceLineIndex: 1, lineIdentity: 1, _id: 1 }).limit(50).explain('executionStats');
      const stats = plan.executionStats;
      return { returned: stats.nReturned, serverMs: stats.executionTimeMillis, documentsExamined: stats.totalDocsExamined, keysExamined: stats.totalKeysExamined };
    });
    await measure('sourceStorage', async () => {
      const stats = await db.command({ collStats: 'dispatch_documents' });
      return { totalStoredDocuments: stats.count, uncompressedMB: Number((stats.size / 1048576).toFixed(2)), diskMB: Number((stats.storageSize / 1048576).toFixed(2)) };
    });
    await measure('postingStates', async () => ({ states: await db.collection('dispatch_lines').aggregate([
      { $match: { voucherDate: { $gte: dispatchProgressFrom }, sourcePresent: true } },
      { $group: { _id: '$processingState', count: { $sum: 1 } } },
    ], { maxTimeMS: 10000 }).toArray() }));
  }
  await client.close();
} else report.measurements.mongoConnection = { available: false, reason: 'MONGODB_URI is not configured' };

const base = process.env.ERP_DISPATCH_BASE_URL || process.env.ERP_BASE_URL;
if (base && (process.env.ERP_DISPATCH_API_KEY || process.env.ERP_AUTH_SERVICE_KEY)) {
  const headers = process.env.ERP_DISPATCH_API_KEY ? { Authorization: `Bearer ${process.env.ERP_DISPATCH_API_KEY}` } : { 'x-service-key': process.env.ERP_AUTH_SERVICE_KEY };
  for (const resource of ['orders', 'transactions']) {
    await measure(`erp${resource}`, async () => {
      const response = await fetch(new URL(`/api/dispatch-service/${resource}?page=1&pageSize=1`, base), { headers, redirect: 'manual', signal: AbortSignal.timeout(25000) });
      const bytes = (await response.arrayBuffer()).byteLength;
      return { available: response.ok, status: response.status, responseBytes: bytes };
    });
  }
}
console.log(JSON.stringify(report, null, 2));
