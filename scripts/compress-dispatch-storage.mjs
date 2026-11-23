// Requires a verified backup and a deployed reader/writer handshake. Updates
// only tallyXml fields with compare-and-set guards; never deletes records.
import './lib/server-runtime.mjs';
import { MongoClient, BSON } from 'mongodb';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, open, writeFile } from 'node:fs/promises';
import { createGunzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { assertDispatchCompressionReader, dispatchCompressionUpdate } from '../src/lib/dispatch-compression-migration.mjs';

const argument = key => process.argv.find(value => value.startsWith(`--${key}=`))?.slice(key.length + 3);
const reader = argument('reader-url') || process.env.DISPATCH_MCP_PUBLIC_URL;
if (!reader) throw new Error('Set DISPATCH_MCP_PUBLIC_URL in .env or supply --reader-url with the current app origin.');
const database = process.env.MONGODB_DB || 'paras_pdf_extraction';
const names = ['dispatch_documents', 'dispatch_lines', 'dispatch_audit'];
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 2, compressors: ['zlib'], serverSelectionTimeoutMS: 10000, socketTimeoutMS: 90000 });
let journal;
try {
  await assertDispatchCompressionReader(reader, { token: process.env.TALLY_BRIDGE_TOKEN, database });
  if (!process.argv.includes('--apply')) { console.log(JSON.stringify({ readerReady: true, databaseWrites: 0 })); }
  else {
    const backupDirectory = argument('backup-dir');
    if (!backupDirectory) throw new Error('Supply --backup-dir with a verified compression-preview backup.');
    const manifest = JSON.parse(await readFile(path.join(backupDirectory, 'manifest.json'), 'utf8'));
    for (const name of names) {
      const row = manifest.collections?.find(item => item.name === name);
      if (!row?.backupVerified || !row.backupSha256) throw new Error('A complete verified backup is required.');
      const hash = createHash('sha256');
      await pipeline(createReadStream(path.join(backupDirectory, `${name}.ejsonl.gz`)), createGunzip(), async source => { for await (const chunk of source) hash.update(chunk); });
      if (hash.digest('hex') !== row.backupSha256) throw new Error('Backup checksum failed. No writes performed.');
    }
    const directory = path.resolve('backups', `dispatch-compression-apply-${Date.now()}`);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    journal = await open(path.join(directory, 'rollback.ejsonl'), 'wx', 0o600);
    await client.connect(); const db = client.db(database);
    const results = [];
    for (const name of names) {
      let batch = [], planned = 0, matched = 0;
      const flush = async () => {
        if (!batch.length) return;
        for (const item of batch) await journal.write(`${BSON.EJSON.stringify({ collection: name, _id: item.filter._id, original: item.original, compressed: item.update.$set }, { relaxed: false })}\n`);
        // The exact pre-image is durable before sending any database update.
        await journal.sync();
        const result = await db.collection(name).bulkWrite(batch.map(item => ({ updateOne: { filter: item.filter, update: item.update } })), { ordered: true });
        matched += result.matchedCount; planned += batch.length; batch = [];
      };
      for await (const row of db.collection(name).find({}, { batchSize: 10, maxTimeMS: 120000 })) {
        const update = dispatchCompressionUpdate(row);
        if (update) batch.push(update);
        if (batch.length >= 20) await flush();
      }
      await flush(); results.push({ collection: name, planned, matched, concurrentChangesSkipped: planned - matched });
      console.log(JSON.stringify(results.at(-1)));
    }
    await writeFile(path.join(directory, 'result.json'), JSON.stringify({ completedAt: new Date(), results }, null, 2), { mode: 0o600 });
    console.log(JSON.stringify({ completed: true, rollbackDirectory: directory, results }));
  }
} catch (error) {
  console.error(JSON.stringify({ failure: { name: error.name, message: String(error.message).replace(/mongodb(?:\+srv)?:\/\/\S+/gi, '[database URI]') } }));
  process.exitCode = 1;
} finally { await journal?.close(); await client.close(); }
