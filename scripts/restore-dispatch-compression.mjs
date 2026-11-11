// Restore only unchanged compressed XML fields from the migration journal.
// Dry-run by default. No posting state, source version or ERP data is touched.
import { MongoClient, BSON } from 'mongodb';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { dispatchCompressionRestore } from '../src/lib/dispatch-compression-migration.mjs';

process.loadEnvFile('.env.local');
const file = process.argv.find(value => value.startsWith('--journal='))?.slice(10);
if (!file) throw new Error('Supply --journal with the private rollback.ejsonl file.');
const apply = process.argv.includes('--apply');
const names = new Set(['dispatch_documents', 'dispatch_lines', 'dispatch_audit']);
const client = new MongoClient(process.env.MONGODB_URI, { compressors: ['zlib'], serverSelectionTimeoutMS: 10000, socketTimeoutMS: 90000 });
try {
  if (apply) await client.connect();
  const db = client.db(process.env.MONGODB_DB || 'paras_pdf_extraction');
  let records = 0, restored = 0;
  for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
    if (!line.trim()) continue;
    const record = BSON.EJSON.parse(line, { relaxed: false });
    if (!names.has(record.collection)) throw new Error('Invalid rollback collection.');
    const plan = dispatchCompressionRestore(record);
    records++;
    if (apply) restored += (await db.collection(record.collection).updateOne(plan.filter, plan.update)).matchedCount;
  }
  console.log(JSON.stringify({ apply, records, restored, skippedConcurrentChanges: apply ? records - restored : null }));
} finally { await client.close(); }
