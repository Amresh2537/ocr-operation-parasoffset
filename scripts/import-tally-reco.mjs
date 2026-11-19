// Reconcile source facts in MongoDB. This CLI imports no ERP transport.
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { MongoClient, ObjectId, BSON } from 'mongodb';
import { tallyRecoPlan } from '../src/lib/tally-reco-import.mjs';
import { dispatchReviewSummary } from '../src/lib/dispatch-review-summary.mjs';
import { dispatchPostingStatus } from '../src/lib/dispatch-posting-status.mjs';

for (const file of ['.env.local', '.env']) if (existsSync(file)) process.loadEnvFile(file);
const directory = 'output/tally-reco-october-20261118';
const filename = process.argv[2];
const apply = process.argv.includes('--apply');
if (!filename || process.env.MONGODB_DB !== 'parasoffset') throw Error('Workbook and verified parasoffset database required');
const input = JSON.parse(await readFile(`${directory}/parsed.json`, 'utf8'));
if (createHash('sha256').update(await readFile(filename)).digest('hex') !== input.sha256) throw Error('Workbook checksum differs');
const importId = `tally-reco:${input.sha256}`;
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 3, serverSelectionTimeoutMS: 10000, socketTimeoutMS: 45000 });
const actor = { type: 'user-request-tally-reconciliation', message: 'Update October missing fields and add unmatched invoices for review.' };
const counter = (counts, key) => { counts[key] = (counts[key] || 0) + 1; };
try {
  await client.connect();
  const db = client.db('parasoffset');
  const previous = await db.collection('dispatch_reconciliation_imports').findOne({ _id: importId });
  if (previous?.readbackVerified) { console.log(JSON.stringify({ alreadyApplied: true, ...previous.summary })); }
  else {
    const policy = await db.collection('dispatch_settings').findOne({ _id: 'received-automation' });
    if (!policy?.companyKey) throw Error('Company identity missing');
    const companyKey = policy.companyKey;
    const scope = { companyKey, voucherDate: { $gte: '2026-10-01', $lte: '2026-10-31' } };
    const [documents, rows, identities] = await Promise.all([
      db.collection('dispatch_documents').find(scope).toArray(),
      db.collection('dispatch_lines').find(scope).toArray(),
      db.collection('dispatch_documents').find({ companyKey, voucherDate: { $gte: '2026-04-01', $lt: '2027-04-01' } }, { projection: { companyKey: 1, voucherGuid: 1, voucherTypeName: 1, voucherNumber: 1, voucherDate: 1 } }).toArray(),
    ]);
    const plan = tallyRecoPlan(input, documents, rows);
    if (plan.errors.length) throw Error(`Source validation failed: ${JSON.stringify(plan.errors.slice(0, 5))}`);
    if ([...plan.plans.map(p => p.parsed), ...plan.unmatched].some(p => p.companyKey !== companyKey)) throw Error('Workbook company differs');
    const identityConflicts = plan.unmatched.filter(p => identities.some(d => d.voucherTypeName === p.voucher.Type && d.voucherNumber === p.voucher.Number));
    if (identityConflicts.length) throw Error(`Existing fiscal-year invoice number requires reconciliation: ${identityConflicts.map(p => p.voucher.Number).join(', ')}`);
    const at = new Date();
    const hold = { importId, at, manualApprovalRequired: true, reason: 'Reconciled October source awaits review before posting.' };
    const evidence = (parsed, incoming, changes = [], conflicts = []) => ({ importId, at, fileName: input.fileName, sha256: input.sha256,
      companyGuid: parsed.voucher.CompanyGUID, tallyVoucherGuid: parsed.voucher.VoucherGUID, tallyAlterId: Number(parsed.voucher.ALTERID),
      voucherSheet: 'Vouchers', voucherRow: parsed.voucher._row, itemSheet: 'Items', itemRow: incoming.sourceRow,
      rawXmlUrl: incoming.raw.RawXML, references: incoming.evidence, incomingFields: incoming.fields, changes, conflicts });
    let report = { importId, sourceFile: input.fileName, sha256: input.sha256, period: { from: '2026-10-01', to: '2026-10-31' }, at,
      sourceVouchers: input.vouchers.length, sourceItems: input.items.length, matchedVouchers: plan.plans.length,
      matchedItems: plan.plans.reduce((n, p) => n + p.parsed.lines.length, 0), protectedRows: plan.protectedRows.length,
      updatedVouchers: 0, updatedRows: 0, evidenceRows: 0, newVouchers: 0, newRows: 0, cancelledVouchers: 0,
      filledByField: {}, expandedByField: {}, correctedByField: {}, conflictsByField: {}, requiredMissingAfter: {},
      requiredMissingBefore: {}, existingRequiredMissingAfter: {}, optionalMissingAfter: {}, details: [], erpWrites: 0, manualReviewRequired: true };
    let jobs = [], expectedRows = [], expectedDocuments = [];
    for (const entry of plan.plans) {
      const { document, parsed } = entry;
      const afterLines = [...document.lines];
      const updates = [];
      let changedDocument = false;
      for (const item of entry.mapped) {
        const { row, incoming, fields, changes, conflicts } = item;
        const needsReview = changes.length > 0 || conflicts.length > 0;
        const proof = evidence(parsed, incoming, changes, conflicts);
        const next = { ...row, ...fields, tallyRecoImportId: importId, tallyRecoEvidence: proof, updatedAt: at, version: Number(row.version || 0) + 1,
          ...(needsReview ? { processingState: 'REVIEW_REQUIRED', reportOnly: true, reviewHold: { ...hold, previousReportOnly: row.reportOnly },
            proposedPayloads: [], automaticMatch: null, suggestedMatch: null, candidateOrders: [], erpOrderEvidence: null,
            flags: [{ code: 'tally_reco_review', severity: 'block', reason: 'Updated source details require review; previous ERP matching has been cleared.' },
              ...(conflicts.length ? [{ code: 'tally_reco_conflict', severity: 'block', reason: `Existing values retained where the new export differs: ${conflicts.map(c => c.field).join(', ')}.` }] : [])] } : {}) };
        next.postingStatus = { ...dispatchPostingStatus(next), checkedAt: at, sourceVersion: next.version };
        const { _id, events, ...set } = next;
        void events;
        updates.push({ updateOne: { filter: { _id, version: row.version ?? { $exists: false }, processingState: row.processingState, attemptId: { $in: [null] }, erpTransactionId: { $in: [null] } },
          update: { $set: set, $push: { events: { at, state: next.processingState, actor, importId, message: `October reconciliation: ${changes.length} source fields updated; ${conflicts.length} differences retained for review.`, changes } } } } });
        afterLines[row.sourceLineIndex] = { ...afterLines[row.sourceLineIndex], ...fields, tallyRecoEvidence: proof };
        expectedRows.push(next);
        report.evidenceRows++;
        if (changes.length) { report.updatedRows++; changedDocument = true; }
        for (const change of changes) counter(change.kind === 'filled' ? report.filledByField : change.kind === 'expanded' ? report.expandedByField : report.correctedByField, change.field);
        for (const conflict of conflicts) counter(report.conflictsByField, conflict.field);
        for (const field of dispatchReviewSummary(row).source.filter(f => f.required && !f.available)) counter(report.requiredMissingBefore, field.label);
        for (const field of dispatchReviewSummary(next).source.filter(f => f.required && !f.available)) counter(report.existingRequiredMissingAfter, field.label);
        report.details.push({ id: String(_id), voucher: row.voucherNumber, date: row.voucherDate, item: row.itemName, action: changes.length ? 'UPDATED' : 'EVIDENCE_ONLY', changes, conflicts });
      }
      if (changedDocument) report.updatedVouchers++;
      if (!updates.length) continue;
      const headerSet = { lines: afterLines, tallyRecoImportId: importId, tallyRecoEvidence: { importId, at, sha256: input.sha256, fileName: input.fileName,
        tallyVoucherGuid: parsed.voucher.VoucherGUID, sourceVoucher: parsed.voucher }, updatedAt: at };
      if (/^GSTIN\s*\/\s*UIN\s*:/i.test(document.partyName)) headerSet.partyName = parsed.voucher.Party;
      expectedDocuments.push({ _id: document._id, voucherGuid: document.voucherGuid });
      jobs.push({ document, updates, documentUpdate: { $set: headerSet } });
    }
    for (const parsed of plan.unmatched) {
      const { voucher } = parsed;
      const isCancelled = /^yes$/i.test(voucher.Cancelled), isOptional = /^yes$/i.test(voucher.Optional);
      const base = { companyKey, company: voucher.Company, voucherGuid: voucher.VoucherGUID, voucherNumber: voucher.Number, voucherTypeName: voucher.Type,
        voucherDate: parsed.date, partyName: voucher.Party, bridgeId: 'tally-reco-import', sourceKind: 'tally-reco', sourcePresent: true,
        syncMode: 'BACKFILL', reportOnly: true, tallyRecoImportId: importId, createdAt: at, updatedAt: at };
      const doc = { _id: new ObjectId(), ...base, date: parsed.date, reference: voucher.Reference, alterId: Number(voucher.ALTERID), sourceVersion: 1,
        isCancelled, isOptional, documentState: isCancelled ? 'CANCELLED' : 'RECEIVED', reviewHold: hold,
        tallyRecoEvidence: { importId, at, sha256: input.sha256, fileName: input.fileName, tallyVoucherGuid: voucher.VoucherGUID, sourceVoucher: voucher },
        source: { invoice: { buyerName: voucher.Buyer, consigneeName: voucher.Consignee, buyerGstin: voucher.BuyerGSTIN, consigneeGstin: voucher.ConsigneeGSTIN,
          buyerAddress: voucher.BuyerAddress, consigneeAddress: voucher.ConsigneeAddress, paymentTerms: voucher.PaymentTerms, dispatchDocumentNumber: voucher.DispatchDocNo,
          vehicleNumber: voucher.Vehicle, destination: voucher.Destination, poNumber: voucher.PONumber }, tallyReco: { sha256: input.sha256, voucherRow: voucher._row, rawXmlUrl: voucher.RawXML } }, lines: [] };
      const inserted = [];
      for (const incoming of parsed.lines) {
        const row = { _id: new ObjectId(), ...base, ...incoming.fields, sourceLineIndex: incoming.sourceLineIndex, lineIdentity: `tally-item-${incoming.sourceLineIndex + 1}`,
          sourceAlterId: doc.alterId, version: 1, quantityRole: !incoming.fields.itemName || incoming.fields.quantity == null ? 'accounting_only' : incoming.quantityRole,
          processingState: isCancelled ? 'SOURCE_CANCELLED' : isOptional ? 'SOURCE_OPTIONAL' : 'REVIEW_REQUIRED', reviewHold: hold,
          source: { format: 'tally-reco-xlsx', sheet: 'Items', row: incoming.sourceRow, description: incoming.fields.description, hsnSac: incoming.raw.HSN_SAC },
          invoiceContext: { invoiceNumber: voucher.Number, invoiceDate: parsed.date, buyer: voucher.Party, consignee: voucher.Consignee, buyerGstin: voucher.BuyerGSTIN,
            poNumber: voucher.PONumber, paymentTerms: voucher.PaymentTerms, dispatchDocumentNumber: voucher.DispatchDocNo,
            jobNumbers: uniqueReferences(parsed.lines, 'jobNumbers'), serialNumbers: uniqueReferences(parsed.lines, 'serialNumbers'),
            lotNumbers: uniqueReferences(parsed.lines, 'lotNumbers'), quantityVerification: 'source_verification_required' },
          tallyRecoEvidence: evidence(parsed, incoming), flags: [{ code: 'tally_reco_review', severity: 'block', reason: 'New October invoice imported for source review; ERP matching and duplicate verification are pending.' }],
          automaticMatch: null, proposedPayloads: [], sourceOriginal: { ...incoming.fields, voucherNumber: voucher.Number, voucherDate: parsed.date, voucherTypeName: voucher.Type, partyName: voucher.Party },
          events: [{ at, state: isCancelled ? 'SOURCE_CANCELLED' : 'REVIEW_REQUIRED', actor, importId, message: 'New October source imported for review. No ERP request sent.' }] };
        row.postingStatus = { ...dispatchPostingStatus(row), checkedAt: at, sourceVersion: 1 };
        doc.lines.push({ ...incoming.fields, lineIdentity: row.lineIdentity, source: row.source, quantityRole: row.quantityRole, tallyRecoEvidence: row.tallyRecoEvidence });
        inserted.push(row); expectedRows.push(row); report.newRows++;
        report.details.push({ id: String(row._id), voucher: row.voucherNumber, date: row.voucherDate, item: row.itemName, action: 'NEW_REVIEW', changes: [], conflicts: [] });
      }
      jobs.push({ insert: doc, rows: inserted }); expectedDocuments.push({ _id: doc._id, voucherGuid: doc.voucherGuid }); report.newVouchers++;
      if (isCancelled) report.cancelledVouchers++;
    }
    for (const row of expectedRows) {
      const review = dispatchReviewSummary(row);
      for (const field of review.source.filter(f => !f.available)) counter(field.required ? report.requiredMissingAfter : report.optionalMissingAfter, field.label);
    }
    report.filledCells = Object.values(report.filledByField).reduce((a, b) => a + b, 0);
    report.expandedCells = Object.values(report.expandedByField).reduce((a, b) => a + b, 0);
    report.correctedCells = Object.values(report.correctedByField).reduce((a, b) => a + b, 0);
    const summary = () => ({ ...report, details: undefined });
    await mkdir(directory, { recursive: true });
    await writeFile(`${directory}/live-plan.json`, JSON.stringify(report, null, 2), { mode: 0o600 });
    if (apply) {
      // Keep the original IDs, before-values and expectations on resume.
      const executionPath = `${directory}/execution-plan.ejson`;
      if (previous?.status === 'IMPORTING') {
        const saved = BSON.EJSON.parse(await readFile(executionPath, 'utf8'));
        if (saved.report.importId !== importId) throw Error('Resume plan belongs to another source');
        ({ report, jobs, expectedRows, expectedDocuments } = saved);
      } else {
        await writeFile(executionPath, BSON.EJSON.stringify({ report, jobs, expectedRows, expectedDocuments }), { mode: 0o600, flag: 'wx' });
      }
      const backupPath = `${directory}/before-apply-${Date.now()}.ejson`;
      await writeFile(backupPath, BSON.EJSON.stringify({ at, documents, rows, policy }, null, 2), { mode: 0o600, flag: 'wx' });
      await db.collection('dispatch_reconciliation_imports').updateOne({ _id: importId }, { $setOnInsert: { createdAt: at, companyKey, fileName: input.fileName, sha256: input.sha256 }, $set: { status: 'IMPORTING', summary: summary(), updatedAt: at } }, { upsert: true });
      // The currently hosted reader predates manual import holds. Disable only
      // automatic source-review release so review rows cannot be auto-approved.
      // Existing released dispatch work keeps its normal automation setting.
      await db.collection('dispatch_settings').updateOne({ _id: 'received-automation', companyKey }, { $set: {
        sourceReviewAuthorized: false, sourceReviewPausedForImport: importId, sourceReviewPausedAt: at,
      } });
      report.automaticSourceReleasePaused = true;
      for (const [index, job] of jobs.entries()) {
        const prior = await db.collection('dispatch_reconciliation_imports').findOne({ _id: importId, completedGuids: job.insert?.voucherGuid || job.document.voucherGuid }, { projection: { _id: 1 } });
        if (prior) continue;
        const session = client.startSession();
        try {
          await session.withTransaction(async () => {
            if (job.insert) {
              const duplicate = await db.collection('dispatch_documents').findOne({ companyKey, voucherTypeName: job.insert.voucherTypeName, voucherNumber: job.insert.voucherNumber, voucherDate: { $gte: '2026-04-01', $lt: '2027-04-01' } }, { session });
              if (duplicate) throw Error(`Invoice appeared during import: ${job.insert.voucherNumber}`);
              await db.collection('dispatch_documents').insertOne(job.insert, { session });
              if (job.rows.length) await db.collection('dispatch_lines').insertMany(job.rows, { session });
            } else {
              const fresh = await db.collection('dispatch_documents').findOne({ _id: job.document._id, updatedAt: job.document.updatedAt }, { session });
              if (!fresh || new Date(fresh.writeLock?.expiresAt || 0) > new Date()) throw Error(`Voucher changed or locked: ${job.document.voucherNumber}`);
              const result = await db.collection('dispatch_lines').bulkWrite(job.updates, { session });
              if (result.matchedCount !== job.updates.length) throw Error(`Concurrent source/write change: ${job.document.voucherNumber}`);
              await db.collection('dispatch_documents').updateOne({ _id: job.document._id }, job.documentUpdate, { session });
            }
            const guid = job.insert?.voucherGuid || job.document.voucherGuid;
            await db.collection('dispatch_reconciliation_imports').updateOne({ _id: importId }, { $addToSet: { completedGuids: guid }, $set: { updatedAt: new Date() } }, { session });
          });
        } finally { await session.endSession(); }
        if ((index + 1) % 40 === 0) console.log(JSON.stringify({ stage: 'importing', completed: index + 1, total: jobs.length }));
      }
      const actual = await db.collection('dispatch_lines').find({ tallyRecoImportId: importId }).toArray();
      const actualMap = new Map(actual.map(row => [String(row._id), row]));
      for (const expected of expectedRows) {
        const row = actualMap.get(String(expected._id));
        if (!row || row.tallyRecoEvidence?.sha256 !== input.sha256) throw Error(`Missing readback: ${expected._id}`);
        for (const field of ['itemName', 'description', 'quantity', 'unit', 'rate', 'amount', 'jobReference', 'serialReference', 'lotReference', 'poNumber', 'challanNo', 'linkedDnNos', 'partyName', 'invoiceContext']) {
          if (JSON.stringify(row[field] ?? null) !== JSON.stringify(expected[field] ?? null)) throw Error(`Readback differs: ${expected._id}/${field}`);
        }
        if (expected.reviewHold?.manualApprovalRequired && !row.reviewHold?.manualApprovalRequired) throw Error('Manual review hold was lost');
      }
      const docCount = await db.collection('dispatch_documents').countDocuments({ tallyRecoImportId: importId });
      if (actual.length !== expectedRows.length || docCount !== expectedDocuments.length) throw Error('Readback counts differ');
      report.readbackVerified = true; report.finishedAt = new Date(); report.backup = backupPath;
      await db.collection('dispatch_reconciliation_imports').updateOne({ _id: importId }, { $set: { status: 'REVIEW_READY', summary: summary(), readbackVerified: true, updatedAt: new Date() } });
      await writeFile(`${directory}/result.json`, JSON.stringify(report, null, 2), { mode: 0o600 });
    }
    console.log(JSON.stringify({ applied: apply, ...summary() }));
  }
} catch (error) {
  console.error(JSON.stringify({ error: error.name, message: String(error.message).replace(/mongodb(?:\+srv)?:\/\/\S+/g, '[redacted]') })); process.exitCode = 1;
} finally { await client.close(); }

function uniqueReferences(lines, key) { return [...new Set(lines.flatMap(line => line.evidence[key]))]; }
