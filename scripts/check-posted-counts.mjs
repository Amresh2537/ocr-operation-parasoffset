// Read-only counter reconciliation. No ERP write calls.
import './lib/server-runtime.mjs';
import { MongoClient } from 'mongodb';
const companyKey = String(process.env.TALLY_COMPANY_NAME || '').trim().toLowerCase().replace(/\s+/g, ' ');
if (process.env.MONGODB_DB !== 'parasoffset' || !companyKey) throw Error('Unexpected company/database');
const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000, maxPoolSize: 2 });
try {
  await client.connect(); const db = client.db('parasoffset');
  const [counts, posted, worker, request] = await Promise.all([
    db.collection('dispatch_lines').aggregate([{ $match: { companyKey, sourcePresent: true, voucherDate: { $gte: '2026-04-01' }, processingState: { $in: ['POSTED', 'ALREADY_RECORDED'] } } },
      { $group: { _id: { month: { $substrBytes: ['$voucherDate', 0, 7] }, state: '$processingState' }, count: { $sum: 1 } } }]).toArray(),
    db.collection('dispatch_lines').find({ companyKey, sourcePresent: true, processingState: 'POSTED' }, { projection: { voucherNumber: 1, voucherDate: 1, erpTransactionId: 1, verifiedAt: 1, proposedPayloads: 1 } }).toArray(),
    db.collection('dispatch_settings').findOne({ _id: 'automatic-worker' }, { projection: { heartbeatAt: 1, status: 1, lastError: 1 } }),
    db.collection('dispatch_settings').findOne({ _id: 'approved-period-posting' }, { projection: { enabled: 1, lastCheckedAt: 1, lastResult: 1 } }),
  ]);
  const { verifyDispatchPayloads } = await import('../src/lib/dispatch-erp-client.js');
  const verified = [];
  for (let offset = 0; offset < posted.length; offset += 3) {
    const batch = await Promise.all(posted.slice(offset, offset + 3).map(async row => {
      if (!row.proposedPayloads?.length) return { voucher: row.voucherNumber, complete: false, reason: 'No retained verification payload' };
      try { const check = await verifyDispatchPayloads(row.proposedPayloads, { strictDocument: true }); return { voucher: row.voucherNumber, complete: check.complete, ids: check.verified.map(tx => tx.id) }; }
      catch (error) { return { voucher: row.voucherNumber, complete: false, error: error.message }; }
    })); verified.push(...batch);
  }
  console.log(JSON.stringify({ at: new Date(), counts, postedRows: posted.length, distinctPostedTransactions: new Set(posted.map(r => r.erpTransactionId).filter(Boolean)).size,
    freshErpVerifiedRows: verified.filter(r => r.complete).length, verification: verified, worker, approved: request && { enabled: request.enabled, lastCheckedAt: request.lastCheckedAt, run: request.lastResult?.run } }));
} finally { await client.close(); }
