// Metadata only across databases visible to the configured account. No data writes.
import { MongoClient } from 'mongodb';
import { readFile, writeFile } from 'node:fs/promises';
for (const file of ['.env.local', '.env']) process.loadEnvFile(file);
const directory = 'reports/mongo-storage-2026-11-06';
const prior = JSON.parse(await readFile(`${directory}/summary.json`, 'utf8'));
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 1, serverSelectionTimeoutMS: 10000, connectTimeoutMS: 10000, socketTimeoutMS: 20000 });
try {
  await client.connect();
  const databases = [];
  for (const { name } of prior.authorizedDatabases.filter(row => !['admin', 'local'].includes(row.name))) {
    try {
      const stats = await client.db(name).command({ dbStats: 1, scale: 1 });
      databases.push({ name, dataBytes: stats.dataSize, indexBytes: stats.indexSize, quotaBasisBytes: stats.dataSize + stats.indexSize, compressedStorageBytes: stats.storageSize, objects: stats.objects });
    } catch (error) { databases.push({ name, unavailable: { name: error.name, code: error.code || null } }); }
  }
  databases.sort((a, b) => (b.quotaBasisBytes || 0) - (a.quotaBasisBytes || 0));
  const totalQuotaBasisBytes = databases.reduce((sum, row) => sum + (row.quotaBasisBytes || 0), 0);
  const result = { checkedAt: new Date().toISOString(), databases, totalQuotaBasisBytes, totalMiB: totalQuotaBasisBytes / 1024 ** 2,
    caveat: 'Authorized databases only. Cluster tier/actual configured quota was not obtained from Atlas management. Data plus indexes follows the documented Free-cluster quota basis.' };
  await writeFile(`${directory}/cluster-summary.json`, `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify(result, null, 2));
} catch (error) { console.error(JSON.stringify({ failure: { name: error.name, code: error.code || null } })); process.exitCode = 1; }
finally { await client.close(); }
