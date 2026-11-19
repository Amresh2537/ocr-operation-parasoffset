import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { MongoClient, BSON } from 'mongodb';

for (const file of ['.env.local', '.env']) if (existsSync(file)) process.loadEnvFile(file);
const directory = 'output/tally-reco-october-20261118';
await mkdir(directory, { recursive: true });
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 3, serverSelectionTimeoutMS: 10000, socketTimeoutMS: 30000 });
try {
  await client.connect();
  const db = client.db(process.env.MONGODB_DB);
  if (db.databaseName !== 'parasoffset') throw Error('Unexpected database');
  const scope = { voucherDate: { $gte: '2026-10-01', $lte: '2026-10-31' } };
  const [documents, rows, policy, runs] = await Promise.all([
    db.collection('dispatch_documents').find(scope).toArray(),
    db.collection('dispatch_lines').find(scope).toArray(),
    db.collection('dispatch_settings').findOne({ _id: 'received-automation' }),
    db.collection('dispatch_push_runs').find({ status: { $in: ['RUNNING', 'BUSY'] } }, { projection: { _id: 1, status: 1, updatedAt: 1, actor: 1, lease: 1 } }).toArray(),
  ]);
  await writeFile(`${directory}/database-snapshot.ejson`, BSON.EJSON.stringify({ at: new Date(), documents, rows, policy, runs }, null, 2), { mode: 0o600 });
  const counts = (items, key) => items.reduce((r, item) => ({ ...r, [item[key]]: (r[item[key]] || 0) + 1 }), {});
  console.log(JSON.stringify({ database: db.databaseName, documents: documents.length, lines: rows.length, companies: counts(rows, 'companyKey'), types: counts(rows, 'voucherTypeName'), states: counts(rows, 'processingState'), policy: { enabled: policy?.enabled, companyKey: policy?.companyKey }, runs, sampleDocumentKeys: Object.keys(documents[0] || {}), sampleRowKeys: Object.keys(rows[0] || {}) }));
} catch (error) {
  console.error(JSON.stringify({ error: error.name, code: error.code, message: String(error.message).replace(/mongodb(?:\+srv)?:\/\/\S+/g, '[redacted]') }));
  process.exitCode = 1;
} finally { await client.close(); }
