import './lib/server-runtime.mjs';
import { MongoClient } from 'mongodb';
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 1, serverSelectionTimeoutMS: 10000 });
try {
  await client.connect(); const db = client.db(process.env.MONGODB_DB);
  const rows = await db.collection('dispatch_lines').find({ sourcePresent: true,
    processingState: { $in: ['UNPROCESSED','REVIEW_REQUIRED','READY_TO_POST','ERROR'] },
    attemptId: { $in: [null] }, erpTransactionId: { $in: [null] }, quantity: { $gt: 0 },
    voucherTypeName: 'Delivery Challan', voucherDate: { $gte: '2026-11-20' },
    jobReference: { $regex: '^\\d+$' }, serialReference: { $regex: '^\\d+$' },
  }, { projection: { voucherNumber: 1, voucherDate: 1, quantity: 1, unit: 1, partyName: 1, description: 1,
    jobReference: 1, serialReference: 1, challanNo: 1, dispatchDocumentNumber: 1, processingState: 1, flags: 1 }, maxTimeMS: 15000 })
    .sort({ voucherDate: -1 }).limit(12).toArray();
  console.log(JSON.stringify(rows));
} finally { await client.close(); }
