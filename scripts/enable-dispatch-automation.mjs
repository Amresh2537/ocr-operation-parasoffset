import './lib/server-runtime.mjs';
import { MongoClient } from 'mongodb';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { dispatchPostingStatus } from '../src/lib/dispatch-posting-status.mjs';

const apply = process.argv.includes('--apply');
const companyKey = String(process.env.TALLY_COMPANY_NAME || '').trim().toLowerCase().replace(/\s+/g, ' ');
if (!companyKey || process.env.MONGODB_DB !== 'parasoffset') throw Error('Unexpected company/database.');
if (String(process.env.DISPATCH_WRITE_ENABLED).toLowerCase() !== 'true') throw Error('Server ERP writes are disabled.');
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 6, serverSelectionTimeoutMS: 10000 });
try {
  await client.connect(); const db = client.db('parasoffset');
  const previous = await db.collection('dispatch_settings').findOne({ _id: 'received-automation' });
  if (previous?.companyKey && previous.companyKey !== companyKey) throw Error('Saved company differs.');
  await writeFile('output/dispatch-automatic/policy-before.json', JSON.stringify(previous, null, 2), { mode: 0o600, flag: 'wx' }).catch(error => { if (error.code !== 'EEXIST') throw error; });
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const scope = { companyKey, sourcePresent: true, voucherDate: { $gte: '2026-04-01', $lte: today } };
  const projection = Object.fromEntries(['companyKey', 'voucherNumber', 'voucherDate', 'voucherTypeName', 'voucherGuid', 'quantityRole', 'detailedSalesImportId',
    'itemName', 'description', 'partyName', 'jobReference', 'serialReference', 'quantity', 'unit', 'challanNo', 'physicalUnit',
    'processingState', 'reviewHold', 'invoiceContext', 'detailedJsonMapping', 'overrides', 'flags', 'lastTechnicalError',
    'existingDocumentCandidates', 'erpTransactionId', 'existingDispatch', 'verifiedAt', 'evaluatedAt', 'version', 'sourceFingerprint'].map(key => [key, 1]));
  const rows = await db.collection('dispatch_lines').find(scope, { projection }).toArray();
  const statuses = rows.map(row => ({ row, postingStatus: { ...dispatchPostingStatus(row), checkedAt: new Date(), sourceVersion: Number(row.version || 0) } }));
  const counts = {}; for (const { postingStatus } of statuses) counts[postingStatus.state] = (counts[postingStatus.state] || 0) + 1;
  if (apply) {
    for (let offset = 0; offset < statuses.length; offset += 100) {
      await db.collection('dispatch_lines').bulkWrite(statuses.slice(offset, offset + 100).map(({ row, postingStatus }) => ({ updateOne: {
        filter: { _id: row._id, version: row.version === undefined ? { $exists: false } : row.version, processingState: row.processingState },
        update: { $set: { postingStatus } },
      } })), { ordered: false });
    }
    await db.collection('dispatch_settings').updateOne({ _id: 'received-automation' }, { $set: {
      enabled: true, sourceReviewAuthorized: true, companyKey, generation: randomUUID(),
      enabledBy: previous?.enabledBy || 'explicit-user-automatic-dispatch', updatedAt: new Date(),
      authorization: 'User explicitly requested ongoing automatic matching/posting of all received entries, with exact reasons for blocked entries.',
    } }, { upsert: true });
  }
  const report = { at: new Date(), apply, companyKey, rows: rows.length, statuses: counts, intervalMs: 30000,
    entries: statuses.map(({ row, postingStatus }) => ({ id: String(row._id), invoice: row.voucherNumber, date: row.voucherDate,
      party: row.partyName, item: row.itemName, job: row.jobReference, quantity: row.quantity, ...postingStatus })) };
  await writeFile('output/dispatch-automatic/activation.json', JSON.stringify(report, null, 2), { mode: 0o600 });
  console.log(JSON.stringify({ ...report, entries: report.entries.length }));
} catch (error) { console.error(JSON.stringify({ name: error.name, code: error.code || null, message: error.message.replace(/mongodb(?:\+srv)?:\/\/\S+/g, '[redacted]') })); process.exitCode = 1; }
finally { await client.close(); }
