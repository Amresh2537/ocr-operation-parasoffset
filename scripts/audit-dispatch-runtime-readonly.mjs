// Read-only live diagnostic: no ERP calls, indexes or database mutations.
import { MongoClient } from 'mongodb';
process.loadEnvFile('.env.local');
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 2, serverSelectionTimeoutMS: 10000, connectTimeoutMS: 10000 });
try {
  await client.connect();
  const db = client.db(process.env.MONGODB_DB || 'paras_pdf_extraction');
  const opts = { maxTimeMS: 15000 };
  const states = await db.collection('dispatch_lines').aggregate([{ $match: { sourcePresent: true } }, { $group: { _id: '$processingState', count: { $sum: 1 } } }], opts).toArray();
  const flags = await db.collection('dispatch_lines').aggregate([{ $match: { sourcePresent: true, processingState: { $nin: ['POSTED', 'ALREADY_RECORDED'] } } }, { $unwind: '$flags' }, { $group: { _id: { code: '$flags.code', reason: '$flags.reason' }, count: { $sum: 1 } } }, { $sort: { count: -1 } }, { $limit: 35 }], opts).toArray();
  const runs = await db.collection('dispatch_push_runs').find({}, { ...opts, projection: { _id: 1, status: 1, cursor: 1, totals: 1, lastResult: 1, startedAt: 1, updatedAt: 1, 'actor.type': 1 } }).sort({ updatedAt: -1 }).limit(5).toArray();
  const errors = await db.collection('dispatch_audit').aggregate([{ $match: { timestamp: { $gte: new Date('2026-11-12T00:00:00+05:30') }, 'actor.type': 'received-push', resolved: false } }, { $group: { _id: { outcome: '$outcome', message: '$message' }, count: { $sum: 1 }, latest: { $max: '$timestamp' } } }, { $sort: { count: -1 } }, { $limit: 25 }], opts).toArray();
  const samples = await db.collection('dispatch_lines').find({ sourcePresent: true, 'flags.code': 'received_push_review' }, { ...opts, projection: { _id: 1, voucherNumber: 1, voucherTypeName: 1, quantity: 1, jobReference: 1, serialReference: 1, flags: 1, lastTechnicalError: 1 } }).limit(6).toArray();
  const posted = await db.collection('dispatch_lines').find({ sourcePresent: true, processingState: 'POSTED' }, { ...opts, projection: { _id: 1, voucherNumber: 1, voucherTypeName: 1, verifiedAt: 1, erpTransactionId: 1, quantity: 1 } }).limit(5).toArray();
  console.log(JSON.stringify({ checkedAt: new Date().toISOString(), states, flags, runs, errors, samples, posted }, null, 2));
} catch (error) { console.log(JSON.stringify({ failure: error.name, code: error.code || null })); process.exitCode = 1; }
finally { await client.close(); }
