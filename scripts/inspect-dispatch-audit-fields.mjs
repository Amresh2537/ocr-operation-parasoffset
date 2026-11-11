import { MongoClient } from 'mongodb';
process.loadEnvFile('.env.local');
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 1, serverSelectionTimeoutMS: 10000 });
try {
  await client.connect();
  const db = client.db(process.env.MONGODB_DB || 'paras_pdf_extraction');
  const rows = await db.collection('dispatch_audit').find({}, { projection: { extractedFields: 1 }, limit: 5 }).toArray();
  function shape(value) {
    if (!value || typeof value !== 'object') return typeof value;
    if (Array.isArray(value)) return ['array'];
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shape(item)]));
  }
  console.log(JSON.stringify(rows.map(row => shape(row.extractedFields)), null, 2));
  for (const field of ['extractedFields', 'extractedFields.source']) {
    const sizes = await db.collection('dispatch_audit').aggregate([
      { $project: { pairs: { $objectToArray: { $cond: [{ $eq: [{ $type: `$${field}` }, 'object'] }, `$${field}`, {}] } } } },
      { $unwind: '$pairs' },
      { $group: { _id: '$pairs.k', rows: { $sum: 1 }, bytes: { $sum: { $bsonSize: { value: '$pairs.v' } } } } },
      { $sort: { bytes: -1 } }, { $limit: 12 },
    ], { maxTimeMS: 30000 }).toArray();
    console.log(JSON.stringify({ field, sizes }));
  }
} finally { await client.close(); }
