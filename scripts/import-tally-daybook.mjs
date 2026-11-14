import { MongoClient, ObjectId, Binary } from 'mongodb';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile, copyFile } from 'node:fs/promises';
import path from 'node:path';

const parsedPath = process.argv[2];
const workbookPath = process.argv[3];
const apply = process.argv.includes('--apply');
if (!parsedPath || !workbookPath) throw new Error('Parsed JSON and source workbook required');
if (process.env.MONGODB_DB !== 'parasoffset') throw new Error('Destination must be parasoffset');
const input = JSON.parse(await readFile(parsedPath, 'utf8'));
const bytes = await readFile(workbookPath);
const hash = value => createHash('sha256').update(value).digest('hex');
if (hash(bytes) !== input.sha256) throw new Error('Workbook changed after parsing');
const normalize = value => String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
const words = value => normalize(value).replace(/[^a-z0-9]+/g, ' ').trim();
const company = process.env.TALLY_COMPANY_NAME;
if (!company || !words(company).startsWith(words(input.company))) throw new Error('Excel company does not match configured Tally company');
const companyKey = normalize(company);
const identity = doc => {
  const date = doc.date || doc.voucherDate;
  const year = Number(date.slice(0, 4)) - (Number(date.slice(5, 7)) < 4 ? 1 : 0);
  return JSON.stringify([normalize(doc.voucherTypeName), normalize(doc.voucherNumber), year]);
};
const directory = path.dirname(parsedPath);
const importId = `excel:${input.sha256}`;
const client = new MongoClient(process.env.MONGODB_URI, { compressors: ['zlib'], maxPoolSize: 4, serverSelectionTimeoutMS: 10000 });
try {
  await client.connect();
  const db = client.db(process.env.MONGODB_DB);
  const previous = await db.collection('dispatch_excel_imports').findOne({ _id: importId }, { projection: { status: 1, result: 1, plan: 1, syncId: 1 } });
  if (previous?.status === 'COMPLETED') {
    console.log(JSON.stringify({ alreadyImported: true, ...previous.result }));
  } else {
    const existing = await db.collection('dispatch_documents').find({ companyKey }, { projection: { _id: 1, voucherGuid: 1, voucherNumber: 1, voucherTypeName: 1, date: 1, voucherDate: 1, excelImportId: 1 } }).toArray();
    const known = new Map();
    for (const doc of existing) {
      const key = identity(doc);
      if (known.has(key)) throw new Error(`Ambiguous existing voucher identity: ${doc.voucherNumber}`);
      known.set(key, doc);
    }
    const plans = input.documents.map(doc => {
      const key = identity(doc);
      const prior = known.get(key);
      if (prior && (prior.date || prior.voucherDate) !== doc.date) throw new Error(`Existing voucher date conflict: ${doc.voucherNumber}`);
      return { document: doc, prior, sameImport: prior?.excelImportId === importId, voucherGuid: prior?.voucherGuid || `excel:${hash(`${companyKey}:${key}`)}` };
    });
    const fresh = plans.filter(plan => !plan.prior || plan.sameImport);
    const summary = { sourceFile: input.fileName, sha256: input.sha256, sourceDocuments: plans.length,
      existingPreserved: plans.length - fresh.length, newDocuments: fresh.length,
      newDeliveryChallans: fresh.filter(p => p.document.voucherTypeName === 'Delivery Challan').length,
      newGstInvoices: fresh.filter(p => p.document.voucherTypeName === 'GST SALE').length,
      newLines: fresh.reduce((n, p) => n + p.document.lines.length, 0),
      reviewLines: fresh.filter(p => !p.document.isOptional && !p.document.isCancelled).reduce((n, p) => n + p.document.lines.length, 0),
      optionalDocuments: fresh.filter(p => p.document.isOptional).length,
      period: [input.summary.from, input.summary.to], database: db.databaseName };
    await writeFile(path.join(directory, 'import-plan.json'), JSON.stringify(summary, null, 2), { mode: 0o600 });
    if (!apply) console.log(JSON.stringify({ dryRun: true, ...summary }));
    else {
      await copyFile(workbookPath, path.join(directory, `source-${input.sha256}.xlsx`));
      const now = new Date();
      const syncId = previous?.syncId || randomUUID();
      await db.collection('dispatch_excel_imports').updateOne({ _id: importId }, { $setOnInsert: { createdAt: now, fileName: input.fileName, sha256: input.sha256, originalWorkbook: new Binary(bytes), company, companyKey, syncId }, $set: { status: 'IMPORTING', updatedAt: now, plan: summary } }, { upsert: true });
      for (let offset = 0; offset < plans.length; offset += 50) {
        const documents = [], lines = [], evidence = [], audits = [];
        for (const plan of plans.slice(offset, offset + 50)) {
          const doc = plan.document;
          const evidenceId = hash(`${importId}:${identity(doc)}`);
          evidence.push({ updateOne: { filter: { _id: evidenceId }, update: { $setOnInsert: { importId, source: doc, voucherGuid: plan.voucherGuid, companyKey, matchedExisting: Boolean(plan.prior && !plan.sameImport), createdAt: now } }, upsert: true } });
          if (plan.prior && !plan.sameImport) continue;
          const challanNo = doc.challanNo || (doc.voucherTypeName === 'Delivery Challan' ? doc.voucherNumber : '');
          const docState = doc.isCancelled ? 'SOURCE_CANCELLED' : doc.isOptional ? 'SOURCE_OPTIONAL' : 'RECEIVED';
          const state = docState === 'RECEIVED' ? 'UNPROCESSED' : docState;
          const flags = [];
          const mapped = doc.lines.map((line, index) => ({ ...line, lineIdentity: `excel-item-${index + 1}`, challanNo, linkedDnNos: doc.linkedDnNos || '', source: { ...line.source, format: 'tally-excel', fileName: input.fileName, fileSha256: input.sha256 } }));
          const document = { ...doc, _id: new ObjectId(), voucherGuid: plan.voucherGuid, company, companyKey,
            date: doc.date, voucherDate: doc.date, alterId: 0, sourceVersion: input.sha256,
            challanNo, linkedDnNos: doc.linkedDnNos || '', documentState: docState, lines: mapped,
            source: { ...doc.source, format: 'tally-excel', fileName: input.fileName, fileSha256: input.sha256 },
            sourceKind: 'excel', excelImportId: importId, bridgeId: 'excel-import', syncId,
            reportOnly: false, syncMode: 'BACKFILL', createdAt: now, updatedAt: now, sourceUpdatedAt: now };
          documents.push({ updateOne: { filter: { companyKey, voucherGuid: plan.voucherGuid }, update: { $setOnInsert: document }, upsert: true } });
          for (const [index, item] of mapped.entries()) {
            const lineId = new ObjectId();
            const row = { ...item, _id: lineId, company, companyKey, voucherGuid: plan.voucherGuid,
              voucherTypeName: doc.voucherTypeName, voucherNumber: doc.voucherNumber, voucherDate: doc.date,
              partyName: doc.partyName, sourceLineIndex: index, sourceAlterId: 0, sourcePresent: true,
              sourceOriginal: { ...item, voucherTypeName: doc.voucherTypeName, voucherNumber: doc.voucherNumber, voucherDate: doc.date, partyName: doc.partyName, voucherReference: doc.reference || '', voucherChallanNo: challanNo, voucherLinkedDnNos: doc.linkedDnNos || '' },
              excelImportId: importId, sourceKind: 'excel', bridgeId: 'excel-import', syncId,
              processingState: state, flags, ruleResult: 'excel_source_import', version: 0,
              reportOnly: false, syncMode: 'BACKFILL', createdAt: now, updatedAt: now,
              events: [{ at: now, state, message: 'Tally source received from Excel; queued for the common automatic dispatch checks.', actor: { type: 'excel-import' } }] };
            lines.push({ updateOne: { filter: { companyKey, voucherGuid: plan.voucherGuid, lineIdentity: item.lineIdentity }, update: { $setOnInsert: row }, upsert: true } });
            audits.push({ updateOne: { filter: { _id: hash(`${evidenceId}:${item.lineIdentity}`) }, update: { $setOnInsert: { at: now, timestamp: now, syncId, bridgeId: 'excel-import', lineId, companyKey, sourceDoc: plan.voucherGuid, docType: doc.voucherTypeName, docNo: doc.voucherNumber, date: doc.date, client: doc.partyName, lineItemRef: item.lineIdentity, ruleResult: 'excel_source_import', outcome: state, flags, resolved: doc.isOptional || doc.isCancelled, actor: { type: 'excel-import' }, message: 'Imported from Tally Excel. Existing ERP and bridge records were preserved.', extractedFields: { itemName: item.itemName, quantity: item.quantity, unit: item.unit, jobReference: item.jobReference || '', source: item.source } } }, upsert: true } });
          }
        }
        const session = client.startSession();
        try {
          await session.withTransaction(async () => {
            if (documents.length) await db.collection('dispatch_documents').bulkWrite(documents, { session });
            if (lines.length) await db.collection('dispatch_lines').bulkWrite(lines, { session });
            if (audits.length) await db.collection('dispatch_audit').bulkWrite(audits, { session });
            await db.collection('dispatch_excel_records').bulkWrite(evidence, { session });
          });
        } finally { await session.endSession(); }
      }
      const actualDocs = await db.collection('dispatch_documents').countDocuments({ excelImportId: importId });
      const actualLines = await db.collection('dispatch_lines').countDocuments({ excelImportId: importId });
      const evidenceCount = await db.collection('dispatch_excel_records').countDocuments({ importId });
      if (actualDocs !== summary.newDocuments || actualLines !== summary.newLines || evidenceCount !== summary.sourceDocuments) throw new Error('Import reconciliation failed');
      const result = { ...summary, verified: true, importedAt: new Date().toISOString() };
      await db.collection('dispatch_sync_runs').updateOne({ syncId }, { $setOnInsert: { syncId, sourceBatchHash: input.sha256, bridgeId: 'excel-import', company, companyKey, reportOnly: false, syncMode: 'BACKFILL', status: 'RECORDED', documentsRecorded: actualDocs, linesRecorded: actualLines, startedAt: now, completedAt: new Date(), sourceKind: 'excel', excelImportId: importId } }, { upsert: true });
      await db.collection('dispatch_excel_imports').updateOne({ _id: importId }, { $set: { status: 'COMPLETED', result, updatedAt: new Date() } });
      await writeFile(path.join(directory, 'import-result.json'), JSON.stringify(result, null, 2), { mode: 0o600 });
      console.log(JSON.stringify(result));
    }
  }
} catch (error) {
  console.error(String(error.message).replace(/mongodb(?:\+srv)?:\/\/\S+/g, '[redacted MongoDB URI]'));
  process.exitCode = 1;
} finally { await client.close(); }
