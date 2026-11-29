// Inspect stored source conflicts without contacting or changing ERP.
import './lib/server-runtime.mjs';
import { MongoClient } from 'mongodb';
const voucherNumber = process.argv[2];
if (!voucherNumber || process.env.MONGODB_DB !== 'parasoffset') throw Error('Voucher number and parasoffset database required');
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 1, serverSelectionTimeoutMS: 10000 });
try {
  await client.connect();
  const rows = await client.db('parasoffset').collection('dispatch_lines').find({ voucherNumber }, { maxTimeMS: 10000,
    projection: { voucherNumber: 1, jobReference: 1, serialReference: 1, quantity: 1, itemName: 1, description: 1, processingState: 1,
      flags: 1, version: 1, overrides: 1, tallySheetEvidence: 1, tallySheetPendingReconciliation: 1, erpTransactionId: 1,
      attemptId: 1, amendment: 1, sourceBeforeChange: 1, updatedAt: 1, reviewHold: 1 } }).limit(30).toArray();
  console.log(JSON.stringify({ rows, databaseMutations: 0, erpWrites: 0 }));
} finally { await client.close(); }
