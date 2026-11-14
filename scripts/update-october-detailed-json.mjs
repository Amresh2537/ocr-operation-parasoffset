// Source-field enrichment only. No ERP client, matching, or posting is imported.
import { existsSync } from 'node:fs';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { detailedInvoiceContext, detailedItemMapping } from '../src/lib/detailed-gst-mapping.mjs';

for (const file of ['.env.local', '.env']) if (existsSync(file)) process.loadEnvFile(file);
if (process.env.MONGODB_DB !== 'parasoffset') throw Error('Expected parasoffset database.');
const directory = 'output/gst-detailed-json-review';
await mkdir(directory, { recursive: true });
const file = 'C:/Users/user/Downloads/DayBook-1-detailed.json';
const bytes = await readFile(file), input = JSON.parse(bytes);
const sha256 = createHash('sha256').update(bytes).digest('hex');
const prior = JSON.parse(await readFile('output/gst-october-reexport/parsed.json', 'utf8'));
const workbookBytes = await readFile('C:/Users/user/Downloads/DayBook-1 (1).xlsx');
if (createHash('sha256').update(workbookBytes).digest('hex') !== prior.sha256) throw Error('Workbook source changed.');
const proof = JSON.parse(await readFile(`${directory}/source-check.json`, 'utf8'));
if (proof.detailedJsonSha256 !== sha256 || proof.workbookSha256 !== prior.sha256 || proof.sourceDifferences !== 0) throw Error('Current JSON must independently match source workbook cells.');
const docs = input.invoices.filter(doc => doc.invoice_number && doc.invoice_date?.startsWith('2026-10-') && doc.items?.length);
if (docs.length !== 92 || docs.reduce((sum, doc) => sum + doc.items.length, 0) !== 325) throw Error('Unexpected October detailed source scope.');
const apply = process.argv.includes('--apply');
const c = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000, socketTimeoutMS: 30000, maxPoolSize: 3 });
try {
  await c.connect(); const db = c.db('parasoffset');
  const policy = await db.collection('dispatch_settings').findOne({ _id: 'received-automation' });
  if (!policy?.companyKey) throw Error('Expected company scope.');
  const storedDocs = await db.collection('dispatch_documents').find({ companyKey: policy.companyKey, voucherTypeName: 'GST SALE',
    voucherNumber: { $in: docs.map(doc => doc.invoice_number) }, voucherDate: { $gte: '2026-10-01', $lte: '2026-10-31' } }).toArray();
  const rows = await db.collection('dispatch_lines').find({ companyKey: policy.companyKey, sourcePresent: true, voucherGuid: { $in: storedDocs.map(doc => doc.voucherGuid) } }).toArray();
  if (storedDocs.length !== 92 || rows.length !== 325) throw Error('Database scope differs.');
  if (rows.some(row => row.attemptId || row.erpTransactionId || ['POSTING', 'POSTED', 'ALREADY_RECORDED', 'VERIFICATION_REQUIRED', 'SOURCE_CHANGED_AFTER_POST'].includes(row.processingState))) throw Error('Protected ERP record found; separate reconciliation required.');
  if (storedDocs.some(doc => doc.writeLock?.expiresAt > new Date())) throw Error('An invoice is being written.');
  const active = await db.collection('dispatch_push_runs').findOne({ 'actor.companyKey': policy.companyKey, status: 'BUSY', updatedAt: { $gte: new Date(Date.now() - 10 * 60000) } });
  if (active) throw Error('A posting worker is active; wait for its claim to settle.');
  const at = new Date(), docOps = [], rowOps = [], expectedDocs = [], expectedRows = [], changes = {}, excludedFooterLabels = [];
  for (const doc of docs) {
    const originals = prior.documents.filter(item => item.voucherNumber === doc.invoice_number && item.date === doc.invoice_date && item.voucherTypeName === 'GST SALE');
    const matches = storedDocs.filter(item => item.voucherNumber === doc.invoice_number && item.voucherDate === doc.invoice_date);
    if (originals.length !== 1 || matches.length !== 1 || originals[0].lines.length !== doc.items.length) throw Error('Invoice identity differs.');
    const originalDoc = originals[0], stored = matches[0], context = detailedInvoiceContext(doc);
    for (const note of doc.linked_delivery_challans || []) {
      const originals = prior.documents.filter(source => source.voucherTypeName === 'Delivery Challan' && source.voucherNumber === note.challan_number && source.date === note.date);
      if (originals.length !== 1 || originals[0].lines.length !== note.items.length) throw Error('Linked DN source identity differs.');
      for (const [index, item] of note.items.entries()) {
        const original = originals[0].lines[index];
        if (original.itemName !== item.description || original.quantity !== item.outward_quantity
          || String(original.unit).trim().toLowerCase() !== String(item.unit).trim().toLowerCase()) throw Error('Linked DN values differ from original workbook.');
      }
    }
    if (doc.quantity_verification === 'matches_linked_dn' && context.physicalQuantity == null) throw Error('Supplied physical quantity verification did not reconcile.');
    const normalizedItems = [];
    for (const [index, item] of doc.items.entries()) {
      const original = originalDoc.lines[index];
      const description = [original.itemName, original.description].filter(Boolean).join('\n');
      // The supplied converter attached the adjacent discount heading to some
      // Bundle descriptions. Keep the workbook's product field unchanged.
      const checkedDescription = item.description === 'Bundle' && item.quantity_role === 'charge_only'
        ? item.full_description.replace(/\nLess\s*:\s*$/i, '') : item.full_description;
      if (checkedDescription !== item.full_description) excludedFooterLabels.push({ invoice: doc.invoice_number, line: index + 1, excludedLabel: 'Less :' });
      if (checkedDescription !== description || Number(item.amount) !== Number(original.amount)
        || item.quantity !== original.quantity || (item.rate != null ? Number(item.rate) : null) !== (original.rate !== '' && original.rate != null ? Number(original.rate) : null)) throw Error(`Detailed source differs from verified original: ${doc.invoice_number}, ${index + 1}`);
      const matches = rows.filter(row => row.voucherGuid === stored.voucherGuid && row.sourceLineIndex === index);
      if (matches.length !== 1) throw Error('Source line identity differs.');
      const row = matches[0];
      const { fields, evidence } = detailedItemMapping(doc, item, context);
      // Existing nonempty data is retained when the JSON has no field. Explicit
      // multiple references and an unconfirmed typo may never choose one value.
      for (const field of ['jobReference', 'serialReference', 'lotReference']) {
        const ambiguous = field === 'jobReference' ? evidence.explicitJobNumbers.length > 1 || evidence.jobNumbersNeedingConfirmation.length
          : field === 'serialReference' ? evidence.serialNumbers.length > 1 : evidence.lotNumbers.length > 1;
        if (!ambiguous && !fields[field] && row[field]) fields[field] = row[field];
      }
      const changed = Object.entries(fields).filter(([field, value]) => JSON.stringify(value) !== JSON.stringify(row[field])).map(([field]) => field);
      for (const field of changed) changes[field] = (changes[field] || 0) + 1;
      const set = { ...fields, invoiceContext: context, detailedJsonMapping: { sha256, fileName: 'DayBook-1-detailed.json', at,
        source: item.source, evidence, changedFields: changed },
        source: { ...row.source, description: original.description || '', details: { ...row.source?.details,
          hsnSac: item.hsn_sac || row.source?.details?.hsnSac || '', productCodeTexts: evidence.productCodeTexts,
          sizeTexts: evidence.sizeTexts, ctpColourTexts: evidence.ctpColourTexts, packingTexts: evidence.packingTexts } },
        updatedAt: at, version: Number(row.version || 0) + 1, processingState: 'REVIEW_REQUIRED', proposedPayloads: [] };
      rowOps.push({ updateOne: { filter: { _id: row._id, version: row.version ?? { $exists: false }, processingState: row.processingState,
        attemptId: { $in: [null] } }, update: { $set: set, $push: { events: { at, state: 'REVIEW_REQUIRED', actor: { type: 'user-request-detailed-json-mapping' },
          message: 'Detailed JSON invoice/item context stored; source quantity checks only, no ERP posting.', changedFields: changed } } } } });
      expectedRows.push({ id: row._id, invoice: doc.invoice_number, item: row.itemName, fields, evidence });
      normalizedItems.push({ ...stored.lines[index], ...fields, invoiceContext: context, detailedJsonEvidence: evidence });
    }
    const docFields = { invoiceContext: context, jobNumbers: context.jobNumbers, serialNumbers: context.serialNumbers, lotNumbers: context.lotNumbers,
      ...(context.jobNumbers.length === 1 && !context.jobNumbersNeedingConfirmation.length ? { jobReference: context.jobNumbers[0] } : {}),
      ...(context.challanNumbers.length === 1 ? { challanNo: context.challanNumbers[0] } : {}),
      ...(context.challanNumbers.length ? { linkedDnNos: context.challanNumbers.join(', ') } : {}),
      ...(doc.po_reference ? { poNumber: doc.po_reference } : {}),
      consignee: context.consignee, buyerGstin: context.buyerGstin, invoiceTotal: context.invoiceTotal,
      physicalQuantityCandidate: context.physicalQuantityCandidate, physicalQuantity: context.physicalQuantity,
      physicalUnit: context.physicalUnit, quantityVerification: context.quantityVerification,
      source: { ...stored.source, invoice: { ...stored.source?.invoice, buyerName: doc.buyer,
        consigneeName: context.consignee, buyerGstin: context.buyerGstin, poNumber: doc.po_reference || stored.source?.invoice?.poNumber || '',
        paymentTerms: context.paymentTerms, dispatchDocumentNumber: context.dispatchDocumentNumber,
        deliveryNoteDate: context.deliveryNoteDate, invoiceTotal: context.invoiceTotal },
        detailedJson: { sha256, sources: doc.sources, context: doc.context || '', deliveryReferenceText: doc.delivery_reference_text || '',
          chargesAndTotals: doc.charges_and_totals || [], linkedDeliveryChallans: doc.linked_delivery_challans || [] } },
      detailedJsonMapping: { sha256, fileName: 'DayBook-1-detailed.json', at }, lines: normalizedItems, updatedAt: at };
    docOps.push({ updateOne: { filter: { _id: stored._id, updatedAt: stored.updatedAt }, update: { $set: docFields } } });
    expectedDocs.push({ id: stored._id, invoice: doc.invoice_number, context });
  }
  const report = { applied: apply, at, database: 'parasoffset', sourceSha256: sha256, sourceFile: file, invoices: 92, itemLines: 325,
    excludedOtherOrIncompleteRecords: input.invoices.length - docs.length, excludedFooterLabels, changedRowFields: changes, erpWrites: 0 };
  if (apply) {
    const backup = `${directory}/before-detailed-json-update.json`;
    if (!existsSync(backup)) await writeFile(backup, JSON.stringify({ at, documents: storedDocs, rows }), { mode: 0o600, flag: 'wx' });
    const session = c.startSession();
    try { await session.withTransaction(async () => {
      const d = await db.collection('dispatch_documents').bulkWrite(docOps, { session });
      const r = await db.collection('dispatch_lines').bulkWrite(rowOps, { session });
      if (d.matchedCount !== 92 || r.matchedCount !== 325) throw Error('Concurrent source change; transaction rolled back.');
    }); } finally { await session.endSession(); }
    const actualDocs = await db.collection('dispatch_documents').find({ _id: { $in: storedDocs.map(doc => doc._id) } }).toArray();
    const actualRows = await db.collection('dispatch_lines').find({ _id: { $in: rows.map(row => row._id) } }).toArray();
    for (const expected of expectedDocs) {
      const actual = actualDocs.find(doc => String(doc._id) === String(expected.id));
      if (actual?.detailedJsonMapping?.sha256 !== sha256 || JSON.stringify(actual.invoiceContext) !== JSON.stringify(expected.context)) throw Error('Invoice context readback failed.');
    }
    for (const expected of expectedRows) {
      const actual = actualRows.find(row => String(row._id) === String(expected.id));
      if (actual?.detailedJsonMapping?.sha256 !== sha256 || Object.entries(expected.fields).some(([field, value]) => JSON.stringify(actual[field]) !== JSON.stringify(value))) throw Error('Line field readback failed.');
    }
    report.readbackVerified = true;
    // Build final counts from persisted values, not the file's summary claims.
    expectedDocs.splice(0, expectedDocs.length, ...actualDocs.map(doc => ({ id: doc._id, invoice: doc.voucherNumber, context: doc.invoiceContext })));
    expectedRows.splice(0, expectedRows.length, ...actualRows.map(row => ({ id: row._id, invoice: row.voucherNumber, item: row.itemName,
      fields: Object.fromEntries(['jobReference', 'serialReference', 'lotReference', 'poNumber', 'challanNo', 'linkedDnNos', 'quantityRole', 'physicalQuantity'].map(field => [field, row[field]])),
      evidence: row.detailedJsonMapping.evidence })));
  }
  const contexts = expectedDocs.map(doc => doc.context);
  report.missingInvoiceFields = Object.fromEntries(['invoiceNumber', 'invoiceDate', 'buyer', 'consignee', 'buyerGstin', 'jobNumbers', 'serialNumbers', 'lotNumbers', 'challanNumbers', 'poNumber', 'physicalQuantityCandidate', 'physicalQuantity']
    .map(field => [field, contexts.filter(context => Array.isArray(context[field]) ? !context[field].length : context[field] == null || context[field] === '').length]));
  report.jobTypoConfirmationInvoices = expectedDocs.filter(doc => doc.context.jobNumbersNeedingConfirmation.length).map(doc => ({ invoice: doc.invoice, candidates: doc.context.jobNumbersNeedingConfirmation }));
  report.multiJobInvoices = expectedDocs.filter(doc => doc.context.jobNumbers.length > 1).map(doc => doc.invoice);
  report.remainingRowFieldBlanks = Object.fromEntries(['jobReference', 'serialReference', 'lotReference', 'poNumber', 'challanNo', 'linkedDnNos']
    .map(field => [field, expectedRows.filter(row => row.fields[field] == null || row.fields[field] === '').length]));
  report.chargeLines = expectedRows.filter(row => row.fields.quantityRole === 'charge_only').length;
  report.physicalItemLines = expectedRows.length - report.chargeLines;
  report.invoiceDetails = expectedDocs;
  report.lineDetails = expectedRows;
  await writeFile(`${directory}/${apply ? 'database-update-result' : 'database-update-preview'}.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ...report, excludedFooterLabels: report.excludedFooterLabels.length, invoiceDetails: undefined, lineDetails: undefined }));
} finally { await c.close(); }
