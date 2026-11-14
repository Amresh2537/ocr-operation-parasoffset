// Map verified Excel facts into existing source fields; this script has no ERP
// transport and cannot post. Multiple references remain explicit candidates.
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { excelDispatchFields, excelItemReferences, missingExcelDispatchFields } from '../src/lib/excel-dispatch-fields.mjs';

for (const file of ['.env.local', '.env']) if (existsSync(file)) process.loadEnvFile(file);
const directory = 'output/gst-october-reexport';
const input = JSON.parse(await readFile(`${directory}/parsed.json`, 'utf8'));
const workbook = await readFile('C:/Users/user/Downloads/DayBook-1 (1).xlsx');
if (createHash('sha256').update(workbook).digest('hex') !== input.sha256) throw Error('Source workbook changed.');
if (process.env.MONGODB_DB !== 'parasoffset') throw Error('Expected parasoffset database.');
const apply = process.argv.includes('--apply');
const docs = input.documents.filter(doc => doc.voucherTypeName === 'GST SALE' && doc.date >= '2026-10-01' && doc.date <= '2026-10-31');
if (docs.length !== 92 || docs.reduce((n, doc) => n + doc.lines.length, 0) !== 325) throw Error('Unexpected October scope.');
const c = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000, socketTimeoutMS: 30000, maxPoolSize: 3 });
try {
  await c.connect(); const db = c.db('parasoffset');
  const policy = await db.collection('dispatch_settings').findOne({ _id: 'received-automation' });
  if (!policy?.companyKey) throw Error('Company scope not configured.');
  const storedDocs = await db.collection('dispatch_documents').find({ companyKey: policy.companyKey, voucherTypeName: 'GST SALE',
    voucherNumber: { $in: docs.map(doc => doc.voucherNumber) }, voucherDate: { $gte: '2026-10-01', $lte: '2026-10-31' } }).toArray();
  const storedRows = await db.collection('dispatch_lines').find({ companyKey: policy.companyKey, sourcePresent: true,
    voucherGuid: { $in: storedDocs.map(doc => doc.voucherGuid) } }).toArray();
  if (storedDocs.length !== 92 || storedRows.length !== 325) throw Error('Stored invoice/line scope differs.');
  if (storedRows.some(row => row.attemptId || row.erpTransactionId || ['POSTING', 'POSTED', 'ALREADY_RECORDED', 'VERIFICATION_REQUIRED', 'SOURCE_CHANGED_AFTER_POST'].includes(row.processingState))) throw Error('Protected ERP record found; field update requires separate review.');
  if (storedDocs.some(doc => doc.writeLock?.expiresAt > new Date())) throw Error('An invoice is being written.');
  const at = new Date(), lineOps = [], docOps = [], details = [], changes = {};
  const observedFields = Object.keys(excelDispatchFields(docs[0], docs[0].lines[0]).fields).filter(key => key !== 'quantityText');
  const missing = Object.fromEntries(observedFields.map(key => [key, 0]));
  const missingInExcel = Object.fromEntries(observedFields.map(key => [key, 0]));
  const ambiguous = { jobReference: 0, serialReference: 0, lotReference: 0 };
  for (const doc of docs) {
    const matches = storedDocs.filter(row => row.voucherNumber === doc.voucherNumber && (row.voucherDate || row.date) === doc.date);
    if (matches.length !== 1) throw Error('Ambiguous voucher identity.');
    const stored = matches[0];
    const invoiceJobs = [...new Set(doc.lines.flatMap(line => excelItemReferences(line).jobs))];
    const invoiceSerials = [...new Set(doc.lines.flatMap(line => excelItemReferences(line).serials))];
    const normalizedLines = [];
    for (const [index, item] of doc.lines.entries()) {
      const matches = storedRows.filter(row => row.voucherGuid === stored.voucherGuid && row.sourceLineIndex === index);
      if (matches.length !== 1) throw Error('Ambiguous source item identity.');
      const row = matches[0], original = row.sourceOriginal || row;
      for (const field of ['itemName', 'description', 'quantity', 'unit', 'rate', 'amount']) {
        if (String(item[field] ?? '') !== String(original[field] ?? '')) throw Error(`Excel changed from retained source: ${doc.voucherNumber}, ${field}`);
      }
      const { fields, refs } = excelDispatchFields(doc, item);
      for (const field of missingExcelDispatchFields(fields, refs)) missingInExcel[field]++;
      const retainedFields = [];
      // A blank export cell cannot erase an existing source detail. The only
      // values cleared are first-choice Job/S.No fields proven ambiguous above.
      for (const field of Object.keys(fields)) {
        const isAmbiguous = (field === 'jobReference' && refs.jobs.length > 1)
          || (field === 'serialReference' && refs.serials.length > 1) || (field === 'lotReference' && refs.lots.length > 1);
        if (!isAmbiguous && (fields[field] == null || fields[field] === '') && row[field] != null && String(row[field]).trim() !== '') {
          fields[field] = row[field]; retainedFields.push(field);
        }
      }
      const absent = missingExcelDispatchFields(fields, refs);
      for (const field of absent) missing[field]++;
      for (const [field, values] of [['jobReference', refs.jobs], ['serialReference', refs.serials], ['lotReference', refs.lots]]) if (values.length > 1) ambiguous[field]++;
      const changed = Object.keys(fields).filter(field => String(fields[field] ?? '') !== String(row[field] ?? ''));
      for (const field of changed) changes[field] = (changes[field] || 0) + 1;
      const evidence = { workbookSha256: input.sha256, fileName: input.fileName, sheet: item.source.sheet, rows: item.source.rows,
        jobNumbers: refs.jobs, serialNumbers: refs.serials, lotNumbers: refs.lots, pairs: refs.pairs,
        invoiceJobNumbers: invoiceJobs, invoiceSerialNumbers: invoiceSerials, allocationRequired: refs.allocationRequired,
        mappedFields: fields, missingFields: absent, retainedExistingFields: retainedFields, checkedAt: at };
      const flags = (row.flags || []).filter(flag => !['excel_reference_ambiguous', 'excel_fields_updated'].includes(flag.code));
      if (refs.allocationRequired) flags.push({ code: 'excel_reference_ambiguous', severity: 'block', reason: 'Multiple printed Job/S.No/LOT references require allocation review; no first reference was selected.' });
      if (changed.length) flags.push({ code: 'excel_fields_updated', severity: 'block', reason: 'Excel source fields updated. Matching must be rechecked after the missing-field audit.' });
      const set = { ...fields, flags, excelReferenceEvidence: evidence, excelFieldMappingAt: at,
        excelFieldMappingSha256: input.sha256, updatedAt: at, version: Number(row.version || 0) + 1,
        ...(changed.length || refs.allocationRequired ? { processingState: 'REVIEW_REQUIRED', proposedPayloads: [] } : {}) };
      lineOps.push({ updateOne: { filter: { _id: row._id, version: row.version ?? { $exists: false },
        attemptId: row.attemptId ?? { $in: [null] }, processingState: row.processingState }, update: { $set: set,
        $push: { events: { at, state: set.processingState || row.processingState, actor: { type: 'user-request-excel-field-mapping' },
          message: 'Verified October Excel fields mapped; no ERP request sent.', changedFields: changed } } } } });
      const itemFields = Object.fromEntries(Object.entries(fields).filter(([field]) => !['voucherNumber', 'voucherTypeName', 'voucherDate', 'partyName'].includes(field)));
      normalizedLines.push({ ...stored.lines[index], ...itemFields, excelReferenceEvidence: evidence });
      details.push({ id: String(row._id), invoice: doc.voucherNumber, date: doc.date, sheet: item.source.sheet, rows: item.source.rows,
        sourceLineIndex: index, item: item.itemName, quantity: item.quantity, missing: absent, ambiguous: refs.allocationRequired,
        jobNumbers: refs.jobs, serialNumbers: refs.serials, lotNumbers: refs.lots, invoiceJobNumbers: invoiceJobs, changedFields: changed, mappedFields: fields });
    }
    docOps.push({ updateOne: { filter: { _id: stored._id, updatedAt: stored.updatedAt }, update: { $set: {
      partyName: doc.partyName, date: doc.date, voucherDate: doc.date, reference: doc.reference || stored.reference || '', poNumber: doc.poNumber || stored.poNumber || '',
      challanNo: doc.challanNo || stored.challanNo || '', linkedDnNos: doc.linkedDnNos || stored.linkedDnNos || '', lines: normalizedLines,
      excelFieldMappingAt: at, excelFieldMappingSha256: input.sha256, updatedAt: at } } } });
  }
  const report = { applied: apply, database: 'parasoffset', sourceFile: input.fileName, sha256: input.sha256, at,
    invoices: 92, lines: 325, changesByField: changes, missingByField: missing, missingInExcelByField: missingInExcel, ambiguousByField: ambiguous,
    linesWithJobAvailableOnInvoice: details.filter(row => row.invoiceJobNumbers.length).length,
    linesWithJobNotPrintedOnItemButAvailableOnInvoice: details.filter(row => row.missing.includes('jobReference') && row.invoiceJobNumbers.length).length,
    invoicesWithNoPrintedJobAnywhere: docs.filter(doc => !doc.lines.some(line => excelItemReferences(line).jobs.length)).map(doc => doc.voucherNumber),
    erpWrites: 0, details };
  if (apply) {
    const backupPath = `${directory}/before-database-field-update.json`;
    if (!existsSync(backupPath)) await writeFile(backupPath, JSON.stringify({ at, documents: storedDocs, rows: storedRows }), { mode: 0o600, flag: 'wx' });
    const session = c.startSession();
    try {
      await session.withTransaction(async () => {
        const docResult = await db.collection('dispatch_documents').bulkWrite(docOps, { session });
        const rowResult = await db.collection('dispatch_lines').bulkWrite(lineOps, { session });
        if (docResult.matchedCount !== 92 || rowResult.matchedCount !== 325) throw Error('Source changed during update; transaction rolled back.');
      });
    } finally { await session.endSession(); }
    const actual = await db.collection('dispatch_lines').find({ _id: { $in: storedRows.map(row => row._id) } }).toArray();
    for (const expected of details) {
      const row = actual.find(row => String(row._id) === expected.id);
      if (!row || row.excelFieldMappingSha256 !== input.sha256 || Object.entries(expected.mappedFields).some(([field, value]) => String(row[field] ?? '') !== String(value ?? ''))) throw Error('Database field readback mismatch.');
    }
    report.readbackVerified = actual.length === 325;
  }
  await writeFile(`${directory}/${apply ? 'database-field-update' : 'database-field-plan'}.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ...report, details: undefined }));
} finally { await c.close(); }
