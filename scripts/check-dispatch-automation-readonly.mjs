// Diagnose automation without scheduling workers or writing ERP/database records.
import './lib/server-runtime.mjs';
import { MongoClient } from 'mongodb';
import { dispatchWorkerHealth } from '../src/lib/dispatch-worker-health.mjs';
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 2, serverSelectionTimeoutMS: 15000 });
try {
  await client.connect();
  const db = client.db(process.env.MONGODB_DB || 'paras_pdf_extraction');
  const options = { maxTimeMS: 15000 };
  const voucher = process.argv.find(value => value.startsWith('--voucher='))?.slice('--voucher='.length);
  if (voucher) {
    const rows = await db.collection('dispatch_lines').find({ voucherNumber: voucher }, { ...options,
      projection: { itemName: 1, description: 1, jobReference: 1, serialReference: 1, challanNo: 1, quantity: 1,
        processingState: 1, flags: 1, candidateOrders: 1, proposedPayloads: 1, automaticMatch: 1, evaluatedAt: 1 },
    }).limit(20).toArray();
    console.log(JSON.stringify({ checkedAt: new Date().toISOString(), voucher, rows }, null, 2));
  } else {
  const [policy, runs, states, flags, errors, worker] = await Promise.all([
    db.collection('dispatch_settings').findOne({ _id: 'received-automation' }, { ...options, projection: { enabled: 1, updatedAt: 1 } }),
    db.collection('dispatch_push_runs').aggregate([
      { $sort: { updatedAt: -1 } }, { $limit: 5 },
      { $project: { status: 1, cursor: 1, queueLength: { $size: { $ifNull: ['$queue', []] } }, totals: 1, lastResult: 1, startedAt: 1, updatedAt: 1 } },
    ], options).toArray(),
    db.collection('dispatch_lines').aggregate([{ $group: { _id: '$processingState', count: { $sum: 1 } } }], options).toArray(),
    db.collection('dispatch_lines').aggregate([
      { $match: { processingState: { $in: ['REVIEW_REQUIRED', 'ERROR', 'READY_TO_POST'] } } },
      { $unwind: '$flags' }, { $match: { 'flags.severity': { $in: ['block', 'technical'] } } },
      { $group: { _id: '$flags.code', count: { $sum: 1 }, reason: { $first: '$flags.reason' } } },
      { $sort: { count: -1 } }, { $limit: 20 },
    ], options).toArray(),
    db.collection('dispatch_lines').find({ processingState: 'ERROR' }, { ...options, projection: { lastTechnicalError: 1, flags: 1, voucherNumber: 1 } }).limit(5).toArray(),
    db.collection('dispatch_settings').findOne({ _id: 'automatic-worker' }, { ...options,
      projection: { companyKey: 1, status: 1, heartbeatAt: 1, lastCompletedAt: 1, lastError: 1, lastResult: 1, intervalMs: 1, pid: 1 } }),
  ]);
  const company = String(process.env.TALLY_COMPANY_NAME || '').trim().toLowerCase().replace(/\s+/g, ' ');
  console.log(JSON.stringify({ checkedAt: new Date().toISOString(), localWritesEnabled: process.env.DISPATCH_WRITE_ENABLED === 'true', policy,
    worker: dispatchWorkerHealth(worker, company), runs, states, flags, errors }, null, 2));
  }
} catch (error) {
  console.error(JSON.stringify({ name: error.name, code: error.code || null }));
  process.exitCode = 1;
} finally { await client.close(); }
