// Reusable schema-v1 importer. MongoDB source updates only; no ERP transport.
import './lib/server-runtime.mjs';
import { mkdir, readFile, writeFile, appendFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { MongoClient, ObjectId, BSON } from 'mongodb';
import { normalizeDispatchJson, mergeDispatchJson, protectedJsonRow, sourceNormal, sourcePresent } from '../src/lib/dispatch-json-import.mjs';

const filename = process.argv[2], apply = process.argv.includes('--apply');
if (!filename || process.env.MONGODB_DB !== 'parasoffset') throw Error('JSON file and verified parasoffset database required');
const bytes = await readFile(filename), sha256 = createHash('sha256').update(bytes).digest('hex');
const input = normalizeDispatchJson(JSON.parse(bytes));
const importId = `dispatch-json:${sha256}`;
const directory = `backups/dispatch-json-${sha256.slice(0, 12)}`;
await mkdir(directory, { recursive: true });
const from = input.vouchers.map(v => v.voucherDate).sort()[0], to = input.vouchers.map(v => v.voucherDate).sort().at(-1);
const rowKeys = ['companyKey', 'voucherGuid', 'voucherNumber', 'invoiceNo', 'deliveryNoteNo', 'voucherTypeName', 'voucherDate', 'partyName', 'sourceLineIndex', 'lineIdentity', 'tallyJsonLineId', 'itemName', 'description', 'quantity', 'quantityText', 'unit', 'rate', 'amount', 'jobReference', 'serialReference', 'lotReference', 'poNumber', 'challanNo', 'linkedDnNos', 'invoiceContext', 'quantityRole', 'processingState', 'sourcePresent', 'sourceAlterId', 'version', 'attemptId', 'erpTransactionId', 'reviewHold', 'reportOnly', 'syncMode', 'tallyRecoEvidence', 'tallyJsonEvidence'];
const projection = Object.fromEntries(rowKeys.map(key => [key, 1]));
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 3, serverSelectionTimeoutMS: 10000, socketTimeoutMS: 45000 });
const actor = { type: 'user-request-json-import', message: 'Update missing invoices and values from the supplied schema-v1 JSON.' };
const add = (counter, field) => { counter[field] = (counter[field] || 0) + 1; };
const serializable = value => BSON.EJSON.stringify(value);
function receipt(v, line, changes = [], conflicts = []) {
  return { importId, sha256, fileName: filename.split('/').at(-1), format: 'dispatch-json-v1', at: new Date(),
    tallyVoucherGuid: v.voucherGuid, lineId: line.lineId, itemRow: line.index + 1, references: line.evidence,
    incomingFields: line.fields, rawXmlUrl: line.raw.rawXmlUrl, changes, conflicts };
}
function build(v, doc, storedRows) {
  const result = { voucher: v.voucherNumber, type: v.voucherTypeName, date: v.voucherDate, sourceGuid: v.voucherGuid, updates: [], inserts: [], protected: [], conflicts: [], changes: [] };
  if (doc && (doc.voucherNumber !== v.voucherNumber || doc.voucherTypeName !== v.voucherTypeName || doc.voucherDate !== v.voucherDate)) return { ...result, skip: 'Existing GUID has a different voucher number/type/date' };
  if (doc && new Date(doc.writeLock?.expiresAt || 0) > new Date()) return { ...result, skip: 'Active voucher write lock' };
  if (storedRows.length > v.normalizedLines.length) return { ...result, skip: 'Export has fewer items than stored source; removal needs review' };
  const now = new Date();
  const hold = { importId, at: now, reason: 'New JSON source awaits automatic source, ERP matching and duplicate checks.' };
  const base = { companyKey: input.companyKey, company: input.companyName, voucherGuid: doc?.voucherGuid || v.voucherGuid, voucherNumber: v.voucherNumber,
    voucherTypeName: v.voucherTypeName, voucherDate: v.voucherDate, partyName: v.partyName || '', sourcePresent: true };
  for (const incoming of v.normalizedLines) {
    const matches = storedRows.filter(row => row.tallyJsonLineId === incoming.lineId || row.sourceLineIndex === incoming.index);
    if (matches.length > 1) return { ...result, skip: 'Ambiguous item identity' };
    const row = matches[0];
    if (row && protectedJsonRow(row)) { result.protected.push({ id: String(row._id), state: row.processingState }); continue; }
    if (row) {
      const identityChanged = sourcePresent(row.itemName) && sourceNormal(row.itemName) !== sourceNormal(incoming.fields.itemName);
      const merged = identityChanged ? { set: {}, changes: [], conflicts: [{ field: 'itemName', existing: row.itemName, incoming: incoming.fields.itemName }] }
        : mergeDispatchJson(row, incoming, v);
      result.conflicts.push(...merged.conflicts.map(c => ({ id: String(row._id), ...c })));
      result.changes.push(...merged.changes);
      const correctedIdentity = v.voucherTypeName === 'Delivery Challan' && v.challanNo === v.voucherNumber
        || v.voucherTypeName === 'GST SALE' && v.invoiceNo === v.voucherNumber && v.challanNo == null;
      const resolvesBusinessDn = correctedIdentity
        && (row.tallyJsonEvidence?.conflicts || row.tallyRecoEvidence?.conflicts || []).some(c => c.field === 'challanNo');
      if (!merged.changes.length && !merged.conflicts.length && !resolvesBusinessDn && !v.isCancelled && !v.isOptional) continue;
      const oldConflicts = (row.tallyJsonEvidence?.conflicts || row.tallyRecoEvidence?.conflicts || []).filter(c => !(c.field === 'challanNo' && correctedIdentity));
      const conflicts = [...new Map([...oldConflicts.filter(c => !sourcePresent(incoming.fields[c.field]) || sourceNormal(incoming.fields[c.field]) !== sourceNormal(row[c.field])), ...merged.conflicts].map(c => [c.field, c])).values()];
      const set = { ...merged.set, tallyJsonImportId: importId, tallyJsonLineId: incoming.lineId, tallyJsonEvidence: receipt(v, incoming, merged.changes, conflicts),
        reviewHold: hold, reportOnly: true, processingState: v.isCancelled ? 'SOURCE_CANCELLED' : v.isOptional ? 'SOURCE_OPTIONAL' : 'REVIEW_REQUIRED',
        flags: [{ code: 'json_source_updated', severity: 'visibility', reason: `${merged.changes.length} source values updated from JSON; fresh automatic checks are required.` },
          ...(conflicts.length ? [{ code: 'json_source_conflict', severity: 'block', reason: `Existing values retained where source differs: ${conflicts.map(c => c.field).join(', ')}.` }] : [])],
        proposedPayloads: [], automaticMatch: null, suggestedMatch: null, candidateOrders: [], erpOrderEvidence: null, updatedAt: now };
      result.updates.push({ row, set });
    } else {
      const context = { invoiceNumber: v.voucherTypeName === 'GST SALE' ? v.voucherNumber : '', invoiceDate: v.voucherDate, buyer: v.partyName,
        consignee: v.sourceFields?.Consignee || '', buyerGstin: v.sourceFields?.BuyerGSTIN || '', paymentTerms: v.sourceFields?.PaymentTerms || '',
        dispatchDocumentNumber: v.dispatchDocumentNumber || '', poNumber: v.poNumber || '', jobNumbers: incoming.evidence.jobNumbers,
        serialNumbers: incoming.evidence.serialNumbers, lotNumbers: incoming.evidence.lotNumbers, quantityVerification: 'source_verification_required' };
      const item = { _id: new ObjectId(), ...base, ...incoming.fields, sourceLineIndex: incoming.index,
        lineIdentity: `json-${createHash('sha256').update(incoming.lineId).digest('hex').slice(0, 24)}`, tallyJsonLineId: incoming.lineId,
        sourceKind: 'tally-json', bridgeId: 'tally-json-import', sourceAlterId: doc?.alterId ?? v.alterId, quantityRole: incoming.quantityRole,
        invoiceContext: context, sourceOriginal: { ...base, ...incoming.fields }, source: { format: 'dispatch-json-v1', lineId: incoming.lineId, rawXmlUrl: incoming.raw.rawXmlUrl },
        tallyJsonImportId: importId, tallyJsonEvidence: receipt(v, incoming), reviewHold: hold, reportOnly: true, syncMode: 'BACKFILL', version: 1,
        processingState: v.isCancelled ? 'SOURCE_CANCELLED' : v.isOptional ? 'SOURCE_OPTIONAL' : 'REVIEW_REQUIRED',
        flags: [{ code: 'json_source_received', severity: 'visibility', reason: 'New JSON item received. Automatic source and ERP checks are pending.' }],
        proposedPayloads: [], automaticMatch: null, createdAt: now, updatedAt: now,
        events: [{ at: now, actor, state: 'REVIEW_REQUIRED', message: 'Missing invoice/item imported from JSON. No ERP request sent by import.' }] };
      result.inserts.push(item);
    }
  }
  return result;
}
try {
  await client.connect(); const db = client.db('parasoffset');
  const policy = await db.collection('dispatch_settings').findOne({ _id: 'received-automation' });
  if (policy?.companyKey !== input.companyKey) throw Error('JSON company differs from the configured database company');
  const existingImport = await db.collection('dispatch_reconciliation_imports').findOne({ _id: importId });
  if (existingImport?.readbackVerified) { console.log(JSON.stringify({ alreadyImported: true, ...existingImport.summary })); }
  else {
    const sourceYears = [...new Set(input.vouchers.map(v => Number(v.voucherDate.slice(0, 4)) - (Number(v.voucherDate.slice(5, 7)) < 4 ? 1 : 0)))];
    if (sourceYears.length !== 1 || sourceYears[0] !== 2026) throw Error('Import is limited to FY 2026–27');
    const scope = { companyKey: input.companyKey, voucherDate: { $gte: '2026-04-01', $lt: '2027-04-01' } };
    const [documents, rows] = await Promise.all([
      db.collection('dispatch_documents').find(scope, { projection: { source: 0, lines: 0 } }).toArray(),
      db.collection('dispatch_lines').find(scope, { projection }).toArray(),
    ]);
    const summary = { sourceFile: filename.split('/').at(-1), sha256, period: { from, to }, sourceVouchers: input.vouchers.length,
      sourceItems: input.vouchers.reduce((n, v) => n + v.normalizedLines.length, 0), matchedVouchers: 0, updatedVouchers: 0, updatedRows: 0,
      newVouchers: 0, newRows: 0, cancelledVouchers: 0, protectedRows: 0, skippedVouchers: 0, filledCells: 0, expandedCells: 0, correctedCells: 0,
      filledByField: {}, conflictsByField: {}, requiredMissingAfter: {}, newByType: {}, newByMonth: {}, sourceMissingChallanVouchers: input.vouchers.filter(v => !v.normalizedLines.some(l => l.fields.challanNo)).length,
      sourceMissingDnLinkVouchers: input.vouchers.filter(v => v.voucherTypeName === 'GST SALE' && !v.linkedDnNos.length).length, erpWrites: 0 };
    const details = [], jobs = [];
    for (const v of input.vouchers) {
      const direct = documents.filter(d => d.voucherGuid === v.voucherGuid || d.tallyJsonVoucherGuid === v.voucherGuid || d.tallyRecoEvidence?.tallyVoucherGuid === v.voucherGuid);
      const matches = direct.length ? direct : documents.filter(d => d.voucherNumber === v.voucherNumber && d.voucherTypeName === v.voucherTypeName && d.voucherDate === v.voucherDate);
      if (matches.length > 1) { summary.skippedVouchers++; details.push({ voucher: v.voucherNumber, reason: 'Ambiguous existing voucher' }); continue; }
      const doc = matches[0];
      if (!doc && documents.some(d => d.voucherTypeName === v.voucherTypeName && d.voucherNumber === v.voucherNumber)) { summary.skippedVouchers++; details.push({ voucher: v.voucherNumber, reason: 'Same fiscal-year voucher number exists with another date/identity' }); continue; }
      const storedRows = doc ? rows.filter(r => r.voucherGuid === doc.voucherGuid && r.sourcePresent) : [];
      const plan = build(v, doc, storedRows);
      if (plan.skip) { summary.skippedVouchers++; details.push({ voucher: v.voucherNumber, reason: plan.skip }); continue; }
      if (doc) summary.matchedVouchers++; else { summary.newVouchers++; add(summary.newByType, v.voucherTypeName); add(summary.newByMonth, v.voucherDate.slice(0, 7)); }
      summary.protectedRows += plan.protected.length;
      if (v.isCancelled) summary.cancelledVouchers++;
      if (plan.updates.length) summary.updatedVouchers++;
      summary.updatedRows += plan.updates.filter(u => u.set.tallyJsonEvidence.changes.length).length;
      summary.newRows += plan.inserts.length;
      for (const change of plan.changes) {
        if (change.kind === 'filled') { summary.filledCells++; add(summary.filledByField, change.field); }
        else if (change.kind === 'expanded') summary.expandedCells++;
        else summary.correctedCells++;
      }
      for (const conflict of plan.conflicts) add(summary.conflictsByField, conflict.field);
      if (plan.updates.length || plan.inserts.length) jobs.push({ v, doc, plan });
      if (plan.conflicts.length) details.push({ voucher: v.voucherNumber, conflicts: plan.conflicts });
    }
    await writeFile(`${directory}/plan.json`, JSON.stringify({ summary, details }, null, 2), { mode: 0o600 });
    console.log(JSON.stringify({ stage: 'validated-plan', apply, ...summary, jobs: jobs.length }));
    if (apply) {
      const approvedRequest = await db.collection('dispatch_settings').findOne({ _id: 'approved-period-posting' });
      await writeFile(`${directory}/automation-before.ejson`, serializable({ policy, approvedRequest }), { mode: 0o600 });
      await db.collection('dispatch_settings').updateOne({ _id: policy._id }, { $set: { enabled: false, sourceImportInProgress: importId } });
      if (approvedRequest) await db.collection('dispatch_settings').updateOne({ _id: approvedRequest._id }, { $set: { enabled: false } });
      try {
      await db.collection('dispatch_reconciliation_imports').updateOne({ _id: importId }, { $setOnInsert: { createdAt: new Date(), companyKey: input.companyKey, fileName: summary.sourceFile, sha256,
        sourceGzip: gzipSync(bytes), sourceEncoding: 'gzip', sourceFormat: 'dispatch-json-v1' }, $set: { status: 'IMPORTING', updatedAt: new Date(), summary } }, { upsert: true });
      const committed = [], deferred = [];
      for (const [index, job] of jobs.entries()) {
        const session = client.startSession();
        let applied;
        try {
          await session.withTransaction(async () => {
            const { v } = job;
            const current = job.doc ? await db.collection('dispatch_documents').findOne({ _id: job.doc._id }, { projection: { source: 0, lines: 0 }, session })
              : await db.collection('dispatch_documents').findOne({ companyKey: input.companyKey, voucherTypeName: v.voucherTypeName, voucherNumber: v.voucherNumber, voucherDate: scope.voucherDate }, { projection: { source: 0, lines: 0 }, session });
            if (!job.doc && current) throw Error('New voucher appeared during import; retry using its current identity');
            const currentRows = current ? await db.collection('dispatch_lines').find({ companyKey: input.companyKey, voucherGuid: current.voucherGuid, sourcePresent: true }, { projection, session }).toArray() : [];
            const plan = build(v, current, currentRows);
            if (plan.skip) throw Error(plan.skip);
            const now = new Date(), docSet = { tallyJsonImportId: importId, tallyJsonVoucherGuid: v.voucherGuid, tallyJsonSourceSha256: sha256, updatedAt: now };
            await appendFile(`${directory}/before.ndjson`, serializable({ at: now, document: current, rows: currentRows }) + '\n', { mode: 0o600 });
            let documentId = current?._id;
            if (!current) {
              documentId = new ObjectId();
              await db.collection('dispatch_documents').insertOne({ _id: documentId, companyKey: input.companyKey, company: input.companyName,
                voucherGuid: v.voucherGuid, voucherTypeName: v.voucherTypeName, voucherNumber: v.voucherNumber, voucherDate: v.voucherDate, date: v.voucherDate, partyName: v.partyName,
                reference: v.sourceFields?.Reference || '', poNumber: v.poNumber || '', challanNo: v.challanNo || '', linkedDnNos: v.linkedDnNos.join(', '),
                alterId: v.alterId, sourceVersion: 1, sourceKind: 'tally-json', bridgeId: 'tally-json-import', reportOnly: true, syncMode: 'BACKFILL',
                isCancelled: v.isCancelled, isOptional: v.isOptional, documentState: v.isCancelled ? 'CANCELLED' : 'RECEIVED',
                source: { json: { importId, fileName: summary.sourceFile, sha256, companyGuid: input.companyGuid, rawXmlUrl: v.sourceFields?.RawXML } },
                lines: [], createdAt: now, ...docSet }, { session });
            }
            for (const { row, set } of plan.updates) {
              const result = await db.collection('dispatch_lines').updateOne({ _id: row._id, version: row.version ?? { $exists: false }, processingState: row.processingState,
                attemptId: { $in: [null] }, erpTransactionId: { $in: [null] } }, { $set: set, $inc: { version: 1 },
                $push: { events: { at: now, actor, state: set.processingState, message: 'JSON source supplemented missing values; conflicts retained for automatic review.', importId, changes: set.tallyJsonEvidence.changes } } }, { session });
              if (result.matchedCount !== 1) throw Error('Item changed during import');
              for (const [field, value] of Object.entries(set)) if (['invoiceNo', 'deliveryNoteNo', 'itemName', 'description', 'quantity', 'quantityText', 'unit', 'rate', 'amount', 'jobReference', 'serialReference', 'lotReference', 'poNumber', 'challanNo', 'linkedDnNos', 'invoiceContext'].includes(field)) docSet[`lines.${row.sourceLineIndex}.${field}`] = value;
            }
            if (plan.inserts.length) {
              await db.collection('dispatch_lines').insertMany(plan.inserts, { session });
              for (const row of plan.inserts) docSet[`lines.${row.sourceLineIndex}`] = { ...row.sourceOriginal, lineIdentity: row.lineIdentity, quantityRole: row.quantityRole, tallyJsonLineId: row.tallyJsonLineId, tallyJsonEvidence: row.tallyJsonEvidence };
            }
            if (v.isCancelled) { docSet.isCancelled = true; docSet.documentState = 'CANCELLED'; }
            if (v.isOptional) docSet.isOptional = true;
            if (current && /^GSTIN\s*\/\s*UIN\s*:/i.test(current.partyName)) docSet.partyName = v.partyName;
            await db.collection('dispatch_documents').updateOne({ _id: documentId }, { $set: docSet }, { session });
            await db.collection('dispatch_reconciliation_imports').updateOne({ _id: importId }, { $addToSet: { completedSourceGuids: v.voucherGuid }, $set: { updatedAt: now } }, { session });
            applied = { voucher: v.voucherNumber, type: v.voucherTypeName, date: v.voucherDate, newDocument: !current, updates: plan.updates.map(u => ({ id: String(u.row._id), set: u.set })),
              inserts: plan.inserts.map(row => ({ id: String(row._id), fields: row.sourceOriginal, state: row.processingState })), protected: plan.protected.length };
          });
          committed.push(applied);
        } catch (error) { deferred.push({ voucher: job.v.voucherNumber, reason: error.message }); }
        finally { await session.endSession(); }
        if ((index + 1) % 100 === 0) console.log(JSON.stringify({ stage: 'importing', processed: index + 1, total: jobs.length, deferred: deferred.length }));
      }
      const imported = await db.collection('dispatch_lines').find({ tallyJsonImportId: importId }, { projection }).toArray();
      const readback = new Map(imported.map(row => [String(row._id), row]));
      for (const record of committed) for (const expected of record.updates) {
        const actual = readback.get(expected.id);
        if (!actual || actual.tallyJsonEvidence?.sha256 !== sha256) throw Error('Import readback evidence mismatch');
        for (const [field, value] of Object.entries(expected.set)) if (rowKeys.includes(field) && !['processingState', 'reviewHold', 'reportOnly', 'proposedPayloads', 'automaticMatch', 'flags'].includes(field)
          && serializable(actual[field]) !== serializable(value)) throw Error(`Readback differs: ${record.voucher}/${field}`);
      }
      for (const record of committed) for (const expected of record.inserts) {
        const actual = readback.get(expected.id);
        if (!actual || Object.entries(expected.fields).some(([field, value]) => rowKeys.includes(field) && serializable(actual[field]) !== serializable(value))) throw Error(`New item readback differs: ${record.voucher}`);
      }
      const final = { ...summary, readbackVerified: true, appliedVouchers: committed.length, deferredVouchers: deferred.length,
        newVouchers: committed.filter(r => r.newDocument).length, newRows: committed.reduce((n, r) => n + r.inserts.length, 0),
        updatedRows: committed.reduce((n, r) => n + r.updates.filter(u => u.set.tallyJsonEvidence.changes.length).length, 0), finishedAt: new Date(),
        filledCells: 0, filledByField: {}, expandedCells: 0, correctedCells: 0, newByType: {}, newByMonth: {},
        updatedVouchers: committed.filter(r => r.updates.some(u => u.set.tallyJsonEvidence.changes.length)).length };
      for (const record of committed) for (const update of record.updates) for (const change of update.set.tallyJsonEvidence.changes) {
        if (change.kind === 'filled') { final.filledCells++; add(final.filledByField, change.field); }
        else if (change.kind === 'expanded') final.expandedCells++; else final.correctedCells++;
      }
      for (const record of committed.filter(r => r.newDocument)) { add(final.newByType, record.type); add(final.newByMonth, record.date.slice(0, 7)); }
      for (const row of imported.filter(r => r.quantityRole !== 'charge_only' && !['SOURCE_CANCELLED', 'SOURCE_OPTIONAL'].includes(r.processingState))) {
        for (const [label, value] of Object.entries({ Challan: row.challanNo, Quantity: row.quantity, Unit: row.unit, Amount: row.amount }))
          if (!sourcePresent(value)) add(final.requiredMissingAfter, label);
      }
      await db.collection('dispatch_reconciliation_imports').updateOne({ _id: importId }, { $set: { status: 'REVIEW_READY', summary: final, readbackVerified: true, deferred, updatedAt: new Date() } });
      await writeFile(`${directory}/result.json`, JSON.stringify({ summary: final, deferred, details }, null, 2), { mode: 0o600 });
      console.log(JSON.stringify({ stage: 'verified', ...final }));
      } finally {
        // Restore exactly the user's prior authorization; neither the import
        // nor the temporary pause grants any new ERP posting permission.
        await db.collection('dispatch_settings').updateOne({ _id: policy._id, sourceImportInProgress: importId }, { $set: { enabled: policy.enabled }, $unset: { sourceImportInProgress: '' } });
        if (approvedRequest) await db.collection('dispatch_settings').updateOne({ _id: approvedRequest._id }, { $set: { enabled: approvedRequest.enabled } });
        if (policy.enabled && process.platform === 'darwin') execFileSync('/bin/launchctl', ['kill', 'SIGTERM', `gui/${process.getuid()}/com.parasoffset.dispatch-auto`], { stdio: 'pipe' });
      }
    }
  }
} catch (error) { console.error(JSON.stringify({ error: error.name, message: String(error.message).replace(/mongodb(?:\+srv)?:\/\/\S+/g, '[redacted]') })); process.exitCode = 1; }
finally { await client.close(); }
