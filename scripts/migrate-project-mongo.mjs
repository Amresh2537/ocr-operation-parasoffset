// Run with both --env-file=.env.local and --env-file=.env.migration-source.
// Copy first; --clear-source <backup-directory> verifies the copy before cleanup.
import { MongoClient, BSON } from 'mongodb';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, open } from 'node:fs/promises';
import path from 'node:path';

const source = new MongoClient(process.env.SOURCE_MONGODB_URI, { compressors: ['zlib'], maxPoolSize: 8, serverSelectionTimeoutMS: 15000, socketTimeoutMS: 120000, promoteLongs: false });
const target = new MongoClient(process.env.MONGODB_URI, { compressors: ['zlib'], maxPoolSize: 8, serverSelectionTimeoutMS: 15000, socketTimeoutMS: 120000, promoteLongs: false });
const clearing = process.argv[2] === '--clear-source';
const backupOnly = process.argv[2] === '--backup-only';
const copyBackup = process.argv[2] === '--copy-backup';
const directory = clearing || copyBackup ? process.argv[3] : path.join('backups', `mongo-transfer-${new Date().toISOString().replaceAll(':', '-')}`);
if (!directory) throw new Error('Backup directory required');
const destination = process.env.MONGODB_DB;
if (destination !== 'parasoffset') throw new Error('Destination must be parasoffset');
if (process.env.MONGODB_URI === process.env.SOURCE_MONGODB_URI) throw new Error('Source and target connections must differ');
const manifestPath = path.join(directory, 'manifest.json');
let manifest;
const save = () => writeFile(manifestPath, JSON.stringify(manifest, null, 2), { mode: 0o600 });
function digest() { return createHash('sha256'); }
async function* orderedDocuments(collection) {
  const ids = await collection.find({}, { projection: { _id: 1 } }).sort({ _id: 1 }).collation({ locale: 'simple' }).toArray();
  for (let offset = 0; offset < ids.length; offset += 400) {
    const requests = [];
    for (let start = offset; start < Math.min(offset + 400, ids.length); start += 50) {
      const keys = ids.slice(start, start + 50).map(doc => doc._id);
      requests.push(collection.find({ _id: { $in: keys } }).sort({ _id: 1 }).collation({ locale: 'simple' }).toArray());
    }
    for (const documents of await Promise.all(requests)) for (const doc of documents) yield doc;
  }
}
async function fingerprint(collection) {
  const hash = digest(); let count = 0;
  for await (const doc of orderedDocuments(collection)) {
    hash.update(BSON.serialize(doc)); count++;
  }
  return { count, sha256: hash.digest('hex') };
}
async function serverFingerprint(collection, filter = {}, omit = []) {
  const rows = await collection.aggregate([
    { $match: filter },
    ...(omit.length ? [{ $unset: omit }] : []),
    { $project: { h: { $toDecimal: { $toHashedIndexKey: '$$ROOT' } } } },
    { $group: { _id: null, count: { $sum: 1 }, sum: { $sum: '$h' }, squares: { $sum: { $pow: [{ $mod: ['$h', 1000000007] }, 2] } } } },
  ], { collation: { locale: 'simple' }, maxTimeMS: 120000 }).toArray();
  const value = rows[0] || { _id: null, count: 0, sum: null, squares: null };
  return { count: value.count, sha256: digest().update(BSON.EJSON.stringify(value)).digest('hex') };
}
const snapshotKeys = new Map();
async function snapshotCoverage(collection, record) {
  if (!snapshotKeys.has(record.file)) {
    const ids = [];
    for await (const doc of backupDocuments(path.join(directory, record.file))) ids.push(doc._id);
    snapshotKeys.set(record.file, ids);
  }
  return collection.countDocuments({ _id: { $in: snapshotKeys.get(record.file) } });
}
function match(actual, expected, label) {
  if (actual.count !== expected.count || actual.sha256 !== expected.sha256) throw new Error(`Verification failed: ${label}`);
}
async function* backupDocuments(file) {
  const handle = await open(file, 'r');
  try {
    let offset = 0;
    while (true) {
      const header = Buffer.alloc(4);
      const first = await handle.read(header, 0, 4, offset);
      if (!first.bytesRead) return;
      if (first.bytesRead !== 4) throw new Error('Truncated BSON header');
      const size = header.readInt32LE();
      if (size < 5 || size > 17 * 1024 * 1024) throw new Error('Invalid BSON size');
      const buffer = Buffer.alloc(size); header.copy(buffer);
      let read = 4;
      while (read < size) {
        const result = await handle.read(buffer, read, size - read, offset + read);
        if (!result.bytesRead) throw new Error('Truncated BSON document');
        read += result.bytesRead;
      }
      yield BSON.deserialize(buffer, { promoteLongs: false });
      offset += size;
    }
  } finally { await handle.close(); }
}
try {
  await Promise.all([source.connect(), ...(backupOnly ? [] : [target.connect()])]);
  const db = target.db(destination);
  if (copyBackup) {
    manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    if (manifest.destination !== destination) throw new Error('Wrong destination');
    const completed = new Set();
    const summaries = new Map();
    let expectedCollections = 0;
    for (const name of new Set([process.env.SOURCE_MONGODB_DB, process.env.SOURCE_TRIAL_DB])) expectedCollections += (await source.db(name).listCollections({}, { nameOnly: true }).toArray()).length;
    let lastProgress = Date.now();
    while (true) {
      try { manifest = JSON.parse(await readFile(manifestPath, 'utf8')); }
      catch { await new Promise(resolve => setTimeout(resolve, 1000)); continue; }
      for (const record of manifest.collections) {
      if (completed.has(`${record.sourceDb}/${record.name}`)) continue;
      const exists = await db.listCollections({ name: record.name }, { nameOnly: true }).hasNext();
      if (!exists) {
        await db.createCollection(record.name, record.options);
      }
        const copied = db.collection(record.name); let batch = []; let bytes = 0;
        const present = new Set((await copied.find({}, { projection: { _id: 1 } }).toArray()).map(doc => BSON.serialize({ _id: doc._id }).toString('base64')));
        let pending = [];
        const upload = async () => {
          if (!batch.length) return;
          pending.push(copied.insertMany(batch)); batch = []; bytes = 0;
          if (pending.length >= 8) { await Promise.all(pending); pending = []; }
        };
        for await (const doc of backupDocuments(path.join(directory, record.file))) {
          if (present.has(BSON.serialize({ _id: doc._id }).toString('base64'))) continue;
          batch.push(doc); bytes += BSON.calculateObjectSize(doc);
          if (batch.length >= 100 || bytes >= 8 * 1024 * 1024) await upload();
        }
        await upload(); await Promise.all(pending);
        for (const index of record.indexes) {
          if (index.name === '_id_' || index.expireAfterSeconds !== undefined) continue;
          const { v, ns, key, ...options } = index;
          await copied.createIndex(key, options);
        }
      const sourceSummary = await serverFingerprint(source.db(record.sourceDb).collection(record.name));
      if (sourceSummary.count !== record.count) throw new Error(`Source count changed: ${record.name}`);
      match(await serverFingerprint(copied), sourceSummary, `destination ${record.name}`);
      summaries.set(`${record.sourceDb}/${record.name}`, sourceSummary);
      completed.add(`${record.sourceDb}/${record.name}`); lastProgress = Date.now();
      console.log(JSON.stringify({ copied: record.name, count: record.count, checksum: 'matched' }));
      }
      if (completed.size === expectedCollections) break;
      if (Date.now() - lastProgress > 30 * 60 * 1000) throw new Error('Backup has not progressed for 30 minutes');
      await new Promise(resolve => setTimeout(resolve, 3000));
    }
    for (const record of manifest.collections) record.serverChecksum = summaries.get(`${record.sourceDb}/${record.name}`);
    manifest.verified = true; manifest.verifiedAt = new Date().toISOString();
    await writeFile(path.join(directory, 'transfer-verification.json'), JSON.stringify(manifest, null, 2), { mode: 0o600 });
    console.log(JSON.stringify({ backupDirectory: directory, verified: true }));
    process.exitCode = 0;
  } else
  if (!clearing) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    manifest = { destination, startedAt: new Date().toISOString(), collections: [], verified: false };
    const names = [...new Set([process.env.SOURCE_MONGODB_DB, process.env.SOURCE_TRIAL_DB])];
    if (names.some(name => !name)) throw new Error('Source database names required');
    const existing = new Set(backupOnly ? [] : (await db.listCollections({}, { nameOnly: true }).toArray()).map(c => c.name));
    const plans = [];
    for (const name of names) {
      for (const collection of await source.db(name).listCollections().toArray()) {
        if (collection.type !== 'collection') throw new Error(`Unsupported collection type: ${collection.name}`);
        if (existing.has(collection.name)) throw new Error(`Destination collection already exists: ${collection.name}`);
        existing.add(collection.name);
        plans.push({ sourceDb: name, name: collection.name, options: collection.options });
      }
    }
    if (!plans.length) throw new Error('Source has no collections');
    for (const plan of plans) {
      const original = source.db(plan.sourceDb).collection(plan.name);
      const indexes = await original.listIndexes().toArray();
      const record = { ...plan, indexes, file: `${plan.sourceDb}--${plan.name}.bson`, count: 0 };
      const file = await open(path.join(directory, record.file), 'wx', 0o600);
      const hash = digest();
      try {
        for await (const doc of orderedDocuments(original)) {
          const buffer = BSON.serialize(doc);
          await file.writeFile(buffer); hash.update(buffer); record.count++;
        }
      } finally { await file.close(); }
      record.sha256 = hash.digest('hex');
      manifest.collections.push(record); await save();
      if (backupOnly) {
        console.log(JSON.stringify({ backedUp: plan.name, sourceDb: plan.sourceDb, count: record.count }));
        continue;
      }
      await db.createCollection(plan.name, plan.options);
      const copied = db.collection(plan.name); let batch = []; let bytes = 0;
      for await (const doc of backupDocuments(path.join(directory, record.file))) {
        batch.push(doc); bytes += BSON.calculateObjectSize(doc);
        if (batch.length >= 100 || bytes >= 8 * 1024 * 1024) { await copied.insertMany(batch); batch = []; bytes = 0; }
      }
      if (batch.length) await copied.insertMany(batch);
      for (const index of indexes) {
        if (index.name === '_id_' || index.expireAfterSeconds !== undefined) continue;
        const { v, ns, key, ...options } = index;
        await copied.createIndex(key, options);
      }
      match(await fingerprint(copied), record, `destination ${plan.name}`);
      console.log(JSON.stringify({ copied: plan.name, sourceDb: plan.sourceDb, count: record.count, checksum: 'matched' }));
    }
    for (const record of manifest.collections) match(await fingerprint(source.db(record.sourceDb).collection(record.name)), record, `source changed: ${record.name}`);
    manifest.backupVerified = true; manifest.verified = !backupOnly; manifest.verifiedAt = new Date().toISOString(); await save();
    console.log(JSON.stringify({ backupDirectory: directory, backupVerified: true, copied: !backupOnly, total: manifest.collections.reduce((n, c) => n + c.count, 0) }));
  } else {
    try { manifest = JSON.parse(await readFile(path.join(directory, 'transfer-verification.json'), 'utf8')); }
    catch { manifest = JSON.parse(await readFile(manifestPath, 'utf8')); }
    if (!manifest.verified || manifest.destination !== destination || manifest.clearedAt) throw new Error('Manifest not eligible for source cleanup');
    if (manifest.collections.some(record => record.serverChecksum) && !manifest.localBackupSha256Verified) throw new Error('Local backup checksums must be verified before cleanup');
    // Check every collection before deleting any source record.
    // Copy-stage checksums already proved destination fidelity. After cutover,
    // the live app may legitimately update destination records; retain those
    // updates and require all original IDs to remain present instead of forcing
    // the destination back to the old snapshot. Source deletion below still
    // requires an exact match to each independently verified BSON backup record.
    for (const record of manifest.collections) {
      match(await (record.serverChecksum ? serverFingerprint(source.db(record.sourceDb).collection(record.name)) : fingerprint(source.db(record.sourceDb).collection(record.name))), record.serverChecksum || record, `source changed: ${record.name}`);
      if (await snapshotCoverage(db.collection(record.name), record) !== record.count) throw new Error(`Destination records missing: ${record.name}`);
    }
    for (const record of manifest.collections) {
      const original = source.db(record.sourceDb).collection(record.name);
      let batch = []; let bytes = 0; let deleted = 0;
      let pending = [];
      const settle = async () => { for (const result of await Promise.all(pending)) deleted += result.deletedCount; pending = []; };
      const flush = async () => {
        if (!batch.length) return;
        pending.push(original.bulkWrite(batch, { ordered: true })); batch = []; bytes = 0;
        if (pending.length >= 8) await settle();
      };
      for await (const doc of backupDocuments(path.join(directory, record.file))) {
        // Delete only records that still exactly match the verified backup.
        // Concurrently modified or new source records remain at the source.
        batch.push({ deleteOne: { filter: { _id: doc._id, $expr: { $eq: ['$$ROOT', { $literal: doc }] } } } });
        bytes += BSON.calculateObjectSize(doc);
        if (batch.length >= 100 || bytes >= 8 * 1024 * 1024) await flush();
      }
      await flush(); await settle();
      const remaining = await original.countDocuments({});
      record.deleted = deleted; record.remaining = remaining; await save();
      console.log(JSON.stringify({ cleared: record.name, deleted, remaining }));
      if (remaining || deleted !== record.count) throw new Error(`Source changed during cleanup: ${record.name}; remaining records preserved`);
    }
    for (const record of manifest.collections) {
      if (await snapshotCoverage(db.collection(record.name), record) !== record.count) throw new Error(`Final destination records missing: ${record.name}`);
      if (await source.db(record.sourceDb).collection(record.name).countDocuments({})) throw new Error(`New source writes detected: ${record.name}`);
    }
    manifest.clearedAt = new Date().toISOString(); await save();
    // Install TTL indexes last so expiry cannot interfere with copy verification.
    for (const record of manifest.collections) for (const index of record.indexes) {
      if (index.expireAfterSeconds === undefined) continue;
      const { v, ns, key, ...options } = index;
      await db.collection(record.name).createIndex(key, options);
    }
    manifest.indexesCompletedAt = new Date().toISOString(); await save();
    console.log(JSON.stringify({ complete: true, backupDirectory: directory, total: manifest.collections.reduce((n, c) => n + c.count, 0) }));
  }
} catch (error) {
  // Driver errors may contain connection strings; never print unsanitized URIs.
  console.error(String(error.message).replace(/mongodb(?:\+srv)?:\/\/\S+/g, '[redacted MongoDB URI]'));
  process.exitCode = 1;
} finally { await Promise.allSettled([source.close(), target.close()]); }
