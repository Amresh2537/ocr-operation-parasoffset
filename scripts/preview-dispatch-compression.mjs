// No database mutations or ERP calls. --backup writes private, verified local
// EJSON gzip backups; the default only measures lossless XML compression.
import { MongoClient, BSON } from 'mongodb';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { createGzip, createGunzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import path from 'node:path';
import { compressDispatchSources, expandDispatchSources } from '../src/lib/dispatch-source-compression.mjs';

process.loadEnvFile('.env.local');
const backup = process.argv.includes('--backup');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const directory = path.resolve('backups', `dispatch-compression-${stamp}`);
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 2, compressors: ['zlib'], serverSelectionTimeoutMS: 10000, socketTimeoutMS: 90000 });
try {
  await client.connect();
  const db = client.db(process.env.MONGODB_DB || 'paras_pdf_extraction');
  if (backup) await mkdir(directory, { recursive: true, mode: 0o700 });
  const collections = [];
  for (const name of ['dispatch_documents', 'dispatch_lines', 'dispatch_audit']) {
    const row = { name, rows: 0, changedRows: 0, beforeBytes: 0, afterBytes: 0 };
    const originalHash = createHash('sha256');
    async function* records() {
      for await (const document of db.collection(name).find({}, { batchSize: 10, maxTimeMS: 120000 })) {
        const packed = compressDispatchSources(document);
        const original = BSON.EJSON.stringify(document, { relaxed: false });
        if (BSON.EJSON.stringify(expandDispatchSources(packed), { relaxed: false }) !== original) throw new Error('Compression changed source data.');
        const before = BSON.calculateObjectSize(document), after = BSON.calculateObjectSize(packed);
        row.rows++; row.beforeBytes += before; row.afterBytes += after;
        if (row.rows % 500 === 0) console.log(JSON.stringify({ phase: 'reading', collection: name, rows: row.rows }));
        if (after < before) row.changedRows++;
        const line = `${original}\n`;
        originalHash.update(line);
        yield line;
      }
    }
    if (backup) {
      const file = path.join(directory, `${name}.ejsonl.gz`);
      await pipeline(Readable.from(records()), createGzip(), createWriteStream(file, { mode: 0o600, flags: 'wx' }));
      const restoredHash = createHash('sha256');
      await pipeline(createReadStream(file), createGunzip(), async source => { for await (const chunk of source) restoredHash.update(chunk); });
      row.backupSha256 = originalHash.digest('hex');
      if (restoredHash.digest('hex') !== row.backupSha256) throw new Error('Backup restore verification failed.');
      row.backupVerified = true;
    } else for await (const ignored of records()) { void ignored; }
    row.savedBytes = row.beforeBytes - row.afterBytes;
    collections.push(row);
    console.log(JSON.stringify(row));
  }
  const result = { checkedAt: new Date().toISOString(), databaseMutations: 0, backupDirectory: backup ? directory : null,
    note: 'Projection for application-level XML compression only. Live readers must support this format before any migration. Disk space savings cannot be inferred from BSON savings.', collections };
  if (backup) await writeFile(path.join(directory, 'manifest.json'), JSON.stringify(result, null, 2), { mode: 0o600 });
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  if (backup) await writeFile(path.join(directory, 'INCOMPLETE.json'), JSON.stringify({ complete: false, failure: error.name }), { mode: 0o600 }).catch(() => {});
  console.error(JSON.stringify({ failure: { name: error.name, code: error.code || null } }));
  process.exitCode = 1;
} finally { await client.close(); }
