// Storage diagnostics only: no index setup, deletes, updates, compaction or ERP calls.
import { MongoClient } from 'mongodb';
import { mkdir, writeFile } from 'node:fs/promises';

for (const file of ['.env.local', '.env']) process.loadEnvFile(file);
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 2, serverSelectionTimeoutMS: 10000, connectTimeoutMS: 10000, socketTimeoutMS: 20000 });
const errorInfo = error => ({ name: error.name, code: error.code ?? null, codeName: error.codeName ?? null });
try {
  await client.connect();
  const db = client.db(process.env.MONGODB_DB || 'paras_pdf_extraction');
  const stats = await db.command({ dbStats: 1, scale: 1 });
  const database = Object.fromEntries(['collections', 'objects', 'avgObjSize', 'dataSize', 'storageSize', 'indexes', 'indexSize', 'totalSize', 'fsUsedSize', 'fsTotalSize'].filter(key => stats[key] != null).map(key => [key, stats[key]]));
  console.log(JSON.stringify({ phase: 'database', ...database }));
  let databases;
  try {
    const result = await db.admin().command({ listDatabases: 1, authorizedDatabases: true });
    databases = result.databases.map(row => ({ name: row.name, sizeOnDisk: row.sizeOnDisk, empty: row.empty }));
  } catch (error) { databases = { unavailable: errorInfo(error) }; }
  const names = (await db.listCollections({}, { nameOnly: true }).toArray()).filter(row => row.type === 'collection').map(row => row.name);
  const collections = [];
  for (const name of names) {
    try {
      const row = await db.command({ collStats: name, scale: 1 });
      collections.push({ name, count: row.count, logicalBytes: row.size, storageBytes: row.storageSize, indexBytes: row.totalIndexSize,
        averageDocumentBytes: row.avgObjSize, indexCount: row.nindexes,
        largestIndexes: Object.entries(row.indexSizes || {}).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, bytes]) => ({ name, bytes })) });
    } catch (error) { collections.push({ name, unavailable: errorInfo(error) }); }
  }
  collections.sort((a, b) => (b.logicalBytes || 0) - (a.logicalBytes || 0));
  console.log(JSON.stringify({ phase: 'collections', collections: collections.slice(0, 12) }));
  const fieldSizes = [];
  for (const collection of collections.slice(0, 3)) {
    try {
      const fields = await db.collection(collection.name).aggregate([
        { $project: { fields: { $map: { input: { $objectToArray: '$$ROOT' }, as: 'field', in: { name: '$$field.k', bytes: { $bsonSize: { value: '$$field.v' } } } } } } },
        { $unwind: '$fields' },
        { $group: { _id: '$fields.name', bytes: { $sum: '$fields.bytes' } } },
        { $sort: { bytes: -1 } }, { $limit: 12 },
      ], { maxTimeMS: 10000 }).toArray();
      fieldSizes.push({ collection: collection.name, fields });
    } catch (error) { fieldSizes.push({ collection: collection.name, unavailable: errorInfo(error) }); }
  }
  const auditGroups = await db.collection('dispatch_audit').aggregate([
    { $group: { _id: { outcome: '$outcome', rule: '$ruleResult' }, events: { $sum: 1 }, bytes: { $sum: { $bsonSize: '$$ROOT' } } } },
    { $sort: { bytes: -1 } }, { $limit: 12 },
  ], { maxTimeMS: 10000 }).toArray();
  const runs = await db.collection('dispatch_sync_runs').find({}, { projection: { _id: 0, startedAt: 1, completedAt: 1, status: 1, error: 1, documentsRecorded: 1, linesRecorded: 1, syncMode: 1 }, maxTimeMS: 10000 }).sort({ startedAt: -1 }).limit(8).toArray();
  const dispatch = await Promise.all(['dispatch_documents', 'dispatch_lines', 'dispatch_audit'].map(async name => ({ name, count: await db.collection(name).countDocuments({}, { maxTimeMS: 10000 }) })));
  const result = { checkedAt: new Date().toISOString(), database, authorizedDatabases: databases, collections, fieldSizes, auditGroups, dispatch, recentRuns: runs };
  await mkdir('reports/mongo-storage-2026-11-06', { recursive: true });
  await writeFile('reports/mongo-storage-2026-11-06/summary.json', `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify({ ...result, collections: collections.slice(0, 12) }, null, 2));
} catch (error) {
  console.error(JSON.stringify({ failure: errorInfo(error) }));
  process.exitCode = 1;
} finally { await client.close(); }
