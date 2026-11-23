// Verify durable source receipts and protected projection values. Read-only.
import './lib/server-runtime.mjs';
import { MongoClient, BSON } from 'mongodb';
import { gunzipSync } from 'node:zlib';
import { mkdir, writeFile } from 'node:fs/promises';
const spreadsheetId = process.argv[2] || process.env.TALLY_SPREADSHEET_ID;
if (!spreadsheetId || process.env.MONGODB_DB !== 'parasoffset') throw Error('Sheet ID and parasoffset database required');
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 2, serverSelectionTimeoutMS: 10000 });
const bytes = value => Buffer.isBuffer(value) ? value : value?._bsontype === 'Binary' ? Buffer.from(value.value()) : Buffer.from(value);
try {
  await client.connect(); const db = client.db('parasoffset');
  const receipts = await db.collection('tally_sheet_sync_state').find({ spreadsheetId }).toArray();
  const counts = { vouchers: 0, Items: 0, Ledgers: 0, Batches: 0, Orders: 0, protectedRowsVerified: 0, projectionBackups: 0 };
  const statuses = {}, errors = [];
  for (const receipt of receipts) {
    const source = await db.collection('tally_sheet_sources').findOne({ _id: receipt._id });
    if (!source || source.sha256 !== receipt.sha256 || source.alterId !== receipt.alterId) { errors.push({ sourceId: receipt._id, reason: 'Receipt/source version differs' }); continue; }
    const payload = JSON.parse(gunzipSync(bytes(source.payloadGzip), { maxOutputLength: 8 * 1024 * 1024 }).toString('utf8'));
    if (payload.voucher.Key !== receipt.sourceKey || payload.voucher.SHA256 !== receipt.sha256 || Number(payload.voucher.ALTERID) !== receipt.alterId) errors.push({ sourceId: receipt._id, reason: 'Source payload identity differs' });
    counts.vouchers++;
    for (const name of ['Items','Ledgers','Batches','Orders']) counts[name] += payload.tables[name].length;
    statuses[receipt.status] = (statuses[receipt.status] || 0) + 1;
    if (receipt.documentId) {
      const document = await db.collection('dispatch_documents').findOne({ _id: receipt.documentId }, { projection: { voucherGuid: 1, tallySheet: 1 } });
      if (!document || document.voucherGuid !== receipt.mappedVoucherGuid) errors.push({ sourceId: receipt._id, reason: 'Legacy voucher mapping differs' });
    }
    const backup = await db.collection('tally_sheet_projection_backups').findOne({ _id: `${receipt._id}:${receipt.sha256}` });
    if (backup) {
      counts.projectionBackups++;
      const before = BSON.EJSON.parse(gunzipSync(bytes(backup.payloadGzip), { maxOutputLength: 12 * 1024 * 1024 }).toString('utf8'));
      for (const old of before.rows.filter(row => row.attemptId || row.erpTransactionId || ['POSTED','ALREADY_RECORDED','POSTING','VERIFICATION_REQUIRED'].includes(row.processingState))) {
        const current = await db.collection('dispatch_lines').findOne({ _id: old._id });
        for (const field of ['voucherGuid','lineIdentity','itemName','description','quantity','unit','rate','amount','jobReference','serialReference','challanNo','erpTransactionId','attemptId'])
          if (BSON.EJSON.stringify(current?.[field] ?? null) !== BSON.EJSON.stringify(old[field] ?? null)) errors.push({ sourceId: receipt._id, reason: `Protected ${field} differs`, lineId: String(old._id) });
        counts.protectedRowsVerified++;
      }
    }
  }
  const report = { verifiedAt: new Date().toISOString(), spreadsheetId, counts, statuses, errors, databaseMutations: 0, erpWrites: 0, passed: errors.length === 0 };
  await mkdir('output/tally-sheet-sync-20261121', { recursive: true });
  await writeFile('output/tally-sheet-sync-20261121/verification.json', JSON.stringify(report, null, 2), { mode: 0o600 });
  console.log(JSON.stringify(report));
  if (errors.length) process.exitCode = 1;
} finally { await client.close(); }
