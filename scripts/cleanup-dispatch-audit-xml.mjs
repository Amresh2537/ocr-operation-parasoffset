// Only duplicate audit XML is removed. No source, bridge, ERP or index changes.
// Each small batch has a durable, read-back-verified private backup BEFORE writes.
import { MongoClient, BSON } from 'mongodb';
import { mkdir, open, readFile, writeFile, readdir } from 'node:fs/promises';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { auditXmlPaths, auditXmlRemoval, auditXmlRestore } from '../src/lib/dispatch-audit-source.mjs';

process.loadEnvFile('.env.local');
const apply = process.argv.includes('--apply');
const restoreIndex = process.argv.indexOf('--restore-dir');
const restoreDirectory = restoreIndex < 0 ? null : process.argv[restoreIndex + 1];
if (restoreIndex >= 0 && !restoreDirectory) throw new Error('--restore-dir requires a directory');
const directory = restoreDirectory || path.resolve('backups', `dispatch-audit-xml-${new Date().toISOString().replace(/[:.]/g, '-')}`);
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 1, compressors: ['zlib'], connectTimeoutMS: 90000, serverSelectionTimeoutMS: 90000, socketTimeoutMS: 180000 });
const summary = { apply, restore: Boolean(restoreDirectory), directory: apply ? directory : null, scanned: 0, modified: 0, skipped: 0, removedStringBytes: 0, batches: 0 };
const digest = data => createHash('sha256').update(data).digest('hex');
try {
  await client.connect();
  const db = client.db(process.env.MONGODB_DB || 'paras_pdf_extraction');
  const collection = db.collection('dispatch_audit');
  const stats = await db.command({ collStats: 'dispatch_audit', scale: 1 });
  summary.before = { count: stats.count, logicalBytes: stats.size, storageBytes: stats.storageSize, indexBytes: stats.totalIndexSize };
  if (restoreDirectory) {
    const manifest = JSON.parse(await readFile(path.join(directory, 'backup.json'), 'utf8'));
    if (manifest.database !== db.databaseName || manifest.collection !== 'dispatch_audit') throw new Error('Backup database mismatch');
    for (const name of (await readdir(directory)).filter(name => /^batch-\d+\.ejson\.gz$/.test(name)).sort()) {
      const payload = gunzipSync(await readFile(path.join(directory, name)));
      const checksum = (await readFile(path.join(directory, `${name}.sha256`), 'utf8')).trim();
      if (digest(payload) !== checksum) throw new Error('Backup checksum mismatch');
      const records = BSON.EJSON.parse(payload.toString(), { relaxed: false });
      const plans = records.map(auditXmlRestore);
      summary.scanned += plans.length;
      if (apply) {
        const result = await collection.bulkWrite(plans.map(plan => ({ updateOne: plan })), { ordered: true });
        summary.modified += result.modifiedCount;
        summary.skipped += plans.length - result.matchedCount;
      }
    }
  } else {
    if (apply) {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await writeFile(path.join(directory, 'backup.json'), JSON.stringify({ database: db.databaseName, collection: 'dispatch_audit', paths: auditXmlPaths }), { mode: 0o600, flag: 'wx' });
    }
    let batch = [];
    async function flush() {
      if (!batch.length) return;
      if (apply) {
        const payload = Buffer.from(BSON.EJSON.stringify(batch.map(({ _id, original }) => ({ _id, original })), { relaxed: false }));
        const file = path.join(directory, `batch-${String(summary.batches).padStart(6, '0')}.ejson.gz`);
        const handle = await open(file, 'wx', 0o600);
        try { await handle.writeFile(gzipSync(payload)); await handle.sync(); } finally { await handle.close(); }
        if (!gunzipSync(await readFile(file)).equals(payload)) throw new Error('Backup read-back failed');
        const checksum = await open(`${file}.sha256`, 'wx', 0o600);
        try { await checksum.writeFile(digest(payload)); await checksum.sync(); } finally { await checksum.close(); }
        const result = await collection.bulkWrite(batch.map(({ filter, update }) => ({ updateOne: { filter, update } })), { ordered: true });
        summary.modified += result.modifiedCount;
        summary.skipped += batch.length - result.matchedCount;
      }
      summary.batches++;
      console.log(JSON.stringify({ phase: 'progress', scanned: summary.scanned, modified: summary.modified }));
      batch = [];
    }
    const query = { $or: auditXmlPaths.map(field => ({ [field]: { $type: 'string' } })) };
    const projection = Object.fromEntries(auditXmlPaths.map(field => [field, 1]));
    // Bound this pass to existing rows; ongoing receiving continues normally.
    const last = await collection.find({}, { projection: { _id: 1 } }).sort({ _id: -1 }).limit(1).next();
    if (last) query._id = { $lte: last._id };
    for await (const row of collection.find(query, { projection, batchSize: 500 })) {
      const plan = auditXmlRemoval(row);
      if (!plan) continue;
      summary.scanned++;
      summary.removedStringBytes += Object.values(plan.original).reduce((sum, value) => sum + Buffer.byteLength(value), 0);
      batch.push(plan);
      if (batch.length === 250) await flush();
    }
    await flush();
    summary.remainingXmlRows = await collection.countDocuments(query);
  }
  const after = await db.command({ collStats: 'dispatch_audit', scale: 1 });
  summary.after = { count: after.count, logicalBytes: after.size, storageBytes: after.storageSize, indexBytes: after.totalIndexSize };
  summary.latestReceive = await db.collection('dispatch_documents').find({}, { projection: { sourceUpdatedAt: 1 } }).sort({ sourceUpdatedAt: -1 }).limit(1).next();
  summary.completedAt = new Date().toISOString();
  if (apply) await writeFile(path.join(directory, restoreDirectory ? 'restore-result.json' : 'result.json'), JSON.stringify(summary, null, 2), { mode: 0o600 });
  console.log(JSON.stringify(summary));
} catch (error) {
  console.error(JSON.stringify({ failure: { name: error.name, message: error.message }, summary }));
  process.exitCode = 1;
} finally { await client.close(); }
