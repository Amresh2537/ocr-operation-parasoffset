// Read-only storage measurements. No cleanup, indexes, retention or ERP calls.
import { MongoClient } from 'mongodb';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
for (const file of ['.env.local', '.env']) if (existsSync(file)) process.loadEnvFile(file);
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 3,
  serverSelectionTimeoutMS: 10000, socketTimeoutMS: 25000, timeoutMS: 30000 });
const report = { at: new Date().toISOString(), readOnly: true, collections: [], fields: [] };
const output = `reports/mongo-space-${Date.now()}.json`;
const statsView = value => Object.fromEntries(['count','size','storageSize','totalIndexSize','nindexes','avgObjSize','indexSizes','totalSize']
  .filter(key => value[key] !== undefined).map(key => [key, value[key]]));
try {
  await client.connect(); const db = client.db(process.env.MONGODB_DB);
  if (db.databaseName !== 'parasoffset') throw Error('Unexpected database.');
  const stats = await db.command({ dbStats: 1, scale: 1 });
  report.database = Object.fromEntries(['collections','objects','dataSize','storageSize','indexSize','totalSize']
    .map(key => [key, stats[key]]));
  const names = (await db.listCollections({}, { nameOnly: true }).toArray()).map(row => row.name);
  for (let i = 0; i < names.length; i += 3) {
    const batch = await Promise.all(names.slice(i, i + 3).map(async name => {
      try {
        const result = await db.collection(name).aggregate([{ $collStats: { storageStats: { scale: 1 } } }], { maxTimeMS: 10000 }).next();
        const s = result.storageStats;
        return { name, ...statsView(s),
          reusableStorageBytes: s.wiredTiger?.['block-manager']?.['file bytes available for reuse'] };
      } catch (error) { return { name, error: error.codeName || error.name }; }
    }));
    report.collections.push(...batch);
  }
  report.collections.sort((a, b) => (b.size || 0) - (a.size || 0));
  console.log(JSON.stringify({ stage: 'collection-stats', database: report.database, top: report.collections.slice(0, 8) }));
  for (const name of ['dispatch_lines','dispatch_documents','dispatch_audit']) {
    try {
      const sample = name === 'dispatch_audit';
      const pipeline = [
        ...(sample ? [{ $sort: { timestamp: -1 } }, { $limit: 3000 }] : []),
        { $project: { fields: { $map: { input: { $objectToArray: '$$ROOT' }, as: 'field',
          in: { name: '$$field.k', bytes: { $bsonSize: { value: '$$field.v' } } } } } } },
        { $unwind: '$fields' }, { $group: { _id: '$fields.name', bytes: { $sum: '$fields.bytes' } } },
        { $sort: { bytes: -1 } }, { $limit: 12 },
      ];
      const fields = await db.collection(name).aggregate(pipeline, { maxTimeMS: 12000 }).toArray();
      report.fields.push({ name, scope: sample ? 'latest 3000 audit records only' : 'entire collection', fields });
    } catch (error) { report.fields.push({ name, error: error.codeName || error.name }); }
  }
  try {
    report.auditLastDay = await db.collection('dispatch_audit').aggregate([
      { $match: { timestamp: { $gte: new Date(Date.now() - 86400000) } } },
      { $group: { _id: { outcome: '$outcome', actor: '$actor.type', message: '$message' },
        count: { $sum: 1 }, bytes: { $sum: { $bsonSize: '$$ROOT' } } } },
      { $sort: { count: -1 } }, { $limit: 12 },
    ], { maxTimeMS: 12000 }).toArray();
    report.auditLatestSample = await db.collection('dispatch_audit').aggregate([
      { $sort: { timestamp: -1 } }, { $limit: 3000 }, { $group: { _id: '$outcome', count: { $sum: 1 },
        earliest: { $min: '$timestamp' }, latest: { $max: '$timestamp' } } },
    ], { maxTimeMS: 10000 }).toArray();
    report.largestLineHistories = await db.collection('dispatch_lines').aggregate([
      { $project: { voucherNumber: 1, processingState: 1, bytes: { $bsonSize: '$$ROOT' },
        events: { $size: { $ifNull: ['$events', []] } },
        eventBytes: { $bsonSize: { value: '$events' } } } },
      { $sort: { eventBytes: -1 } }, { $limit: 5 },
    ], { maxTimeMS: 12000 }).toArray();
  } catch (error) { report.detailError = error.codeName || error.name; }
  report.xmlCompressionSetting = process.env.DISPATCH_SOURCE_COMPRESSION || 'disabled';
} catch (error) {
  report.error = { name: error.name, code: error.code }; process.exitCode = 1;
} finally {
  await writeFile(output, JSON.stringify(report, null, 2), { mode: 0o600 });
  console.log(JSON.stringify({ output, ...report }, null, 2)); await client.close();
}
