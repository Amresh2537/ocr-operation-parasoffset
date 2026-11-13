import { MongoClient, BSON } from 'mongodb';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

const directory = process.argv[2];
if (!directory) throw new Error('Verified backup directory required');
const report = JSON.parse(await readFile(path.join(directory, 'transfer-verification.json'), 'utf8'));
if (!report.verified || !report.localBackupSha256Verified || report.destination !== 'parasoffset' || report.collections.length !== 37) throw new Error('Verified cutover evidence required');
if (process.env.MONGODB_DB !== 'parasoffset' || !process.env.SOURCE_MONGODB_URI?.includes('.xtifsjv.mongodb.net')) throw new Error('Unexpected connections');
const names = [...new Set(report.collections.map(c => c.sourceDb))];
if (names.sort().join(',') !== 'paras_pdf_extraction,paras_pdf_extraction_trial') throw new Error('Unexpected source databases');
const source = new MongoClient(process.env.SOURCE_MONGODB_URI, { compressors: ['zlib'], serverSelectionTimeoutMS: 10000 });
const target = new MongoClient(process.env.MONGODB_URI, { compressors: ['zlib'], serverSelectionTimeoutMS: 10000 });
const identity = id => BSON.serialize({ _id: id }).toString('base64');
try {
  await Promise.all([source.connect(), target.connect()]);
  for (const name of names) {
    const expected = report.collections.filter(c => c.sourceDb === name).map(c => c.name).sort();
    const actual = (await source.db(name).listCollections({}, { nameOnly: true }).toArray()).map(c => c.name).sort();
    if (actual.some(c => !expected.includes(c))) throw new Error(`Unexpected new source collection in ${name}`);
  }
  for (const record of report.collections) {
    const buffer = await readFile(path.join(directory, record.file));
    if (createHash('sha256').update(buffer).digest('hex') !== record.sha256) throw new Error(`Backup checksum mismatch: ${record.name}`);
    const ids = [];
    for (let offset = 0; offset < buffer.length;) {
      const size = buffer.readInt32LE(offset);
      ids.push(BSON.deserialize(buffer.subarray(offset, offset + size), { promoteLongs: false })._id);
      offset += size;
    }
    if (ids.length !== record.count) throw new Error(`Backup count mismatch: ${record.name}`);
    const known = new Set(ids.map(identity));
    const remaining = await source.db(record.sourceDb).collection(record.name).find({}, { projection: { _id: 1 } }).toArray();
    if (remaining.some(doc => !known.has(identity(doc._id)))) throw new Error(`New source records detected: ${record.name}`);
    if (await target.db(report.destination).collection(record.name).countDocuments({ _id: { $in: ids } }) !== ids.length) throw new Error(`Transferred destination IDs missing: ${record.name}`);
  }
  console.log('All 37 verified backups and destination ID coverage checked; no new source records.');
  // The app has already cut over to the destination, and the source was fully
  // checksum-checked before its earlier exact-record cleanup began. The user
  // explicitly requested clearing these two old project databases after move.
  for (const name of names) {
    await source.db(name).dropDatabase();
    console.log(JSON.stringify({ sourceDatabaseRemoved: name }));
  }
  for (const record of report.collections) for (const index of record.indexes) {
    if (index.expireAfterSeconds === undefined) continue;
    const { v, ns, key, ...options } = index;
    await target.db(report.destination).collection(record.name).createIndex(key, options);
  }
  for (const name of names) if ((await source.db(name).listCollections({}, { nameOnly: true }).toArray()).length) throw new Error(`Source database recreated: ${name}`);
  const final = { complete: true, destination: report.destination, collections: report.collections.length, transferredRecords: report.collections.reduce((n, c) => n + c.count, 0), sourceDatabasesRemoved: names, sourceRecordsRemaining: 0, backupSha256Verified: true, completedAt: new Date().toISOString() };
  await writeFile(path.join(directory, 'final-report.json'), JSON.stringify(final, null, 2), { mode: 0o600 });
  console.log(JSON.stringify(final));
} catch (error) {
  console.error(String(error.message).replace(/mongodb(?:\+srv)?:\/\/\S+/g, '[redacted MongoDB URI]'));
  process.exitCode = 1;
} finally { await Promise.allSettled([source.close(), target.close()]); }
