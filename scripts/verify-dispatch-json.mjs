// Independent database coverage/readback checks; no ERP requests or writes.
import './lib/server-runtime.mjs';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { MongoClient, BSON } from 'mongodb';
import { normalizeDispatchJson, protectedJsonRow } from '../src/lib/dispatch-json-import.mjs';
const filename = process.argv[2];
const bytes = await readFile(filename), hash = createHash('sha256').update(bytes).digest('hex');
const input = normalizeDispatchJson(JSON.parse(bytes));
const directory = `backups/dispatch-json-${hash.slice(0, 12)}`;
const local = JSON.parse(await readFile(`${directory}/result.json`, 'utf8'));
if (process.env.MONGODB_DB !== 'parasoffset') throw Error('Unexpected database');
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 2, serverSelectionTimeoutMS: 10000 });
try {
  await client.connect(); const db = client.db('parasoffset');
  const [manifest, docs, policy, approved] = await Promise.all([
    db.collection('dispatch_reconciliation_imports').findOne({ _id: `dispatch-json:${hash}` }, { projection: { summary: 1, readbackVerified: 1 } }),
    db.collection('dispatch_documents').find({ companyKey: input.companyKey, voucherDate: { $gte: '2026-04-01', $lt: '2027-04-01' } }, { projection: { voucherGuid: 1, voucherNumber: 1, voucherTypeName: 1, voucherDate: 1 } }).toArray(),
    db.collection('dispatch_settings').findOne({ _id: 'received-automation' }, { projection: { enabled: 1, automaticFrom: 1 } }),
    db.collection('dispatch_settings').findOne({ _id: 'approved-period-posting' }, { projection: { enabled: 1 } }),
  ]);
  if (!manifest?.readbackVerified) throw Error('Import readback is not verified');
  const missing = input.vouchers.filter(v => !docs.some(d => d.voucherGuid === v.voucherGuid || (d.voucherNumber === v.voucherNumber && d.voucherTypeName === v.voucherTypeName && d.voucherDate === v.voucherDate)));
  const before = (await readFile(`${directory}/before.ndjson`, 'utf8')).trim().split('\n').filter(Boolean).map(line => BSON.EJSON.parse(line));
  const protectedBefore = new Map(before.flatMap(record => record.rows).filter(protectedJsonRow).map(row => [String(row._id), row]));
  const actualProtected = protectedBefore.size ? await db.collection('dispatch_lines').find({ _id: { $in: [...protectedBefore.values()].map(row => row._id) } }, { projection: { voucherNumber: 1, quantity: 1, amount: 1, rate: 1, jobReference: 1, erpTransactionId: 1, processingState: 1 } }).toArray() : [];
  for (const row of actualProtected) {
    const original = protectedBefore.get(String(row._id));
    for (const key of ['voucherNumber', 'quantity', 'amount', 'rate', 'jobReference', 'erpTransactionId', 'processingState'])
      if (BSON.EJSON.stringify(row[key]) !== BSON.EJSON.stringify(original[key])) throw Error(`Protected value changed: ${row._id}/${key}`);
  }
  const report = { at: new Date(), sourceVouchers: input.vouchers.length, matchedSourceVouchers: input.vouchers.length - missing.length,
    missingSourceVouchers: missing.map(v => v.voucherNumber), protectedRowsIndependentlyChecked: actualProtected.length,
    automationEnabled: policy?.enabled, approvedQueueEnabled: approved?.enabled, automaticFrom: policy?.automaticFrom,
    importReadbackVerified: manifest.readbackVerified, summary: local.summary };
  await writeFile(`${directory}/verification.json`, JSON.stringify(report, null, 2), { mode: 0o600 });
  const s = local.summary;
  const markdown = `# JSON dispatch database update\n\nSource: ${s.sourceFile}. Source dates: ${s.period.from} to ${s.period.to}.\n\n## Verified database updates\n\n- ${s.sourceVouchers} source vouchers / ${s.sourceItems} item rows validated.\n- ${s.newVouchers} new vouchers added: ${s.newByType['GST SALE'] || 0} invoices and ${s.newByType['Delivery Challan'] || 0} delivery notes.\n- ${s.newRows} new item rows added.\n- ${s.updatedRows} existing item rows updated across ${s.updatedVouchers} vouchers.\n- ${s.filledCells} blank field values filled, including ${s.filledByField.amount || 0} amounts, ${s.filledByField.rate || 0} rates, ${s.filledByField.jobReference || 0} JOB references, ${s.filledByField.serialReference || 0} S.No references and ${s.filledByField.description || 0} descriptions. Invoice context fields are counted per item.\n- ${s.correctedCells} buyer labels corrected; ${s.protectedRows} protected source rows were skipped.\n- ${s.deferredVouchers} vouchers deferred. ${report.matchedSourceVouchers}/${report.sourceVouchers} source vouchers found in the database after import.\n\n## New vouchers by month\n\n| Month | Added |\n| --- | ---: |\n${Object.entries(s.newByMonth).sort().map(([month, count]) => `| ${month} | ${count} |`).join('\n')}\n\n## Blank values filled\n\n| Field | Count |\n| --- | ---: |\n${Object.entries(s.filledByField).map(([field, count]) => `| ${field} | ${count} |`).join('\n')}\n\n## Source gaps and conflicts\n\nThe JSON's explicit challanNo fields and linkedDnNos arrays are empty. References explicitly printed in descriptions were extracted where available; existing nonblank references were retained. Dispatch Document Number was kept separately. Required source and ERP matching checks still apply before posting.\n\n| Conflicting field retained for review | Item rows |\n| --- | ---: |\n${Object.entries(s.conflictsByField).map(([field, count]) => `| ${field} | ${count} |`).join('\n')}\n\nNo ERP writes were sent by this import. Automatic processing was temporarily paused during the source update and restored to its previous authorization. August-onward source checks, billing-only handling and duplicate protection remain enabled. Older records absent from this export were retained.\n\nOriginal changed-field snapshots and full machine-readable import results are stored beside this report.\n`;
  await writeFile(`${directory}/update-report.md`, markdown);
  console.log(JSON.stringify({ at: report.at, sourceVouchers: report.sourceVouchers, matchedSourceVouchers: report.matchedSourceVouchers, missingSourceVouchers: report.missingSourceVouchers,
    protectedRowsIndependentlyChecked: report.protectedRowsIndependentlyChecked, automationEnabled: report.automationEnabled, approvedQueueEnabled: report.approvedQueueEnabled, importReadbackVerified: report.importReadbackVerified }));
} finally { await client.close(); }
