// Source ingestion only. This module imports no ERP transport or posting code.
import { ObjectId, BSON } from 'mongodb';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { sourceId, planSheetVoucher } from './tally-sheet-sync.mjs';

export const sheetDocumentProjection = Object.fromEntries(['companyKey','voucherGuid','voucherTypeName','voucherNumber','voucherDate','date',
  'tallySheetVoucherGuid','tallyJsonVoucherGuid','tallyRecoEvidence.tallyVoucherGuid','tallyJsonEvidence.tallyVoucherGuid','writeLock','tallySheet','alterId'].map(key => [key, 1]));
export const sheetLineProjection = Object.fromEntries(['companyKey','voucherGuid','lineIdentity','sourceLineIndex','sourcePresent','version','processingState',
  'itemName','description','quantity','quantityText','billedQuantity','billedQuantityText','unit','rate','amount','jobReference','serialReference','lotReference',
  'poNumber','challanNo','linkedDnNos','attemptId','erpTransactionId','tallySheetLine','tallySheetSourceFields','flags','reviewHold','sourceAlterId','sourceFingerprint'].map(key => [key, 1]));
export async function loadSheetTargets(db, companyKey, { session, bundle } = {}) {
  const guid = bundle?.voucher.VoucherGUID;
  const documents = await db.collection('dispatch_documents').find({ companyKey, ...(bundle ? { $or: [
    { voucherGuid: guid }, { tallySheetVoucherGuid: guid }, { tallyJsonVoucherGuid: guid },
    { 'tallyRecoEvidence.tallyVoucherGuid': guid }, { 'tallyJsonEvidence.tallyVoucherGuid': guid },
    { voucherNumber: bundle.voucher.Number, voucherTypeName: bundle.voucher.Type },
  ] } : {}) }, { projection: sheetDocumentProjection, session, maxTimeMS: 15000 }).toArray();
  const rows = bundle && !documents.length ? [] : await db.collection('dispatch_lines').find({ companyKey,
    ...(bundle ? { voucherGuid: { $in: documents.map(doc => doc.voucherGuid) } } : {}), sourcePresent: { $ne: false } },
  { projection: sheetLineProjection, session, maxTimeMS: 15000 }).toArray();
  return [documents, rows];
}
const sourceFields = (bundle, incoming) => ({ format: 'tally-google-sheet', spreadsheetId: bundle.spreadsheetId,
  row: incoming.sourceRow, description: incoming.fields.description, item: incoming.raw, allocations: incoming.allocations });
const context = bundle => ({ invoiceNumber: bundle.voucher.Number, invoiceDate: bundle.voucherDate, buyer: bundle.voucher.Buyer,
  consignee: bundle.voucher.Consignee, buyerGstin: bundle.voucher.BuyerGSTIN, poNumber: bundle.voucher.PONumber,
  paymentTerms: bundle.voucher.PaymentTerms, dispatchDocumentNumber: bundle.voucher.DispatchDocNo });

export async function storeSheetBundle(client, db, bundle) {
  if (db.databaseName !== 'parasoffset') throw Error('Unexpected Sheet sync database');
  const id = sourceId(bundle.spreadsheetId, bundle.key);
  const session = client.startSession();
  let outcome;
  try {
    await session.withTransaction(async () => {
      const options = { session };
      const accepted = await db.collection('tally_sheet_sync_state').findOne({ _id: id }, options);
      if (accepted && Number(accepted.alterId) > Number(bundle.state.ALTERID)) throw Error('Stale Sheet source cannot overwrite newer accepted state');
      if (accepted?.sha256 === bundle.state.SHA256 && Number(accepted.alterId) === Number(bundle.state.ALTERID)) { outcome = { status: 'UNCHANGED', key: bundle.key }; return; }
      const [documents, rows] = await loadSheetTargets(db, bundle.companyKey, { ...options, bundle });
      const plan = planSheetVoucher(bundle, documents, rows);
      if (plan.status === 'BUSY') { outcome = { status: 'BUSY', key: bundle.key }; return; }
      const now = new Date(), actor = { type: 'tally-sheet-sync', spreadsheetId: bundle.spreadsheetId };
      const source = { spreadsheetId: bundle.spreadsheetId, key: bundle.key, sha256: bundle.state.SHA256,
        alterId: Number(bundle.state.ALTERID), completedAt: bundle.state.CompletedAt, readAt: bundle.readAt };
      const hold = { importId: `tally-sheet:${id}`, at: now, manualApprovalRequired: true, reason: 'Google Sheet source awaits verified reconciliation before ERP posting.' };
      const raw = JSON.stringify({ source, voucher: bundle.voucher, tables: bundle.tables });
      if (Buffer.byteLength(raw) > 8 * 1024 * 1024) throw Error('Sheet source voucher exceeds safe storage limit');
      const previous = await db.collection('tally_sheet_sources').findOne({ _id: id }, { ...options, projection: { sha256: 1, payloadGzip: 1, alterId: 1, updatedAt: 1 } });
      if (previous) await db.collection('tally_sheet_source_versions').updateOne({ _id: `${id}:${previous.sha256}` },
        { $setOnInsert: { sourceId: id, ...previous, _id: `${id}:${previous.sha256}`, archivedAt: now } }, { ...options, upsert: true });
      await db.collection('tally_sheet_sources').updateOne({ _id: id }, { $set: { ...source, companyKey: bundle.companyKey,
        tallyVoucherGuid: bundle.voucher.VoucherGUID, voucherNumber: bundle.voucher.Number, voucherDate: bundle.voucherDate,
        encoding: 'gzip-json-v1', payloadGzip: gzipSync(Buffer.from(raw)), status: plan.status, reason: plan.reason || '', updatedAt: now },
        $setOnInsert: { createdAt: now } }, { ...options, upsert: true });
      let document = plan.document;
      const projectionWrites = [];
      const existingIds = (plan.documents || (document ? [document] : [])).map(doc => doc._id);
      if (existingIds.length) {
        const beforeDocuments = await db.collection('dispatch_documents').find({ _id: { $in: existingIds } }, options).toArray();
        const beforeRows = await db.collection('dispatch_lines').find({ companyKey: bundle.companyKey,
          voucherGuid: { $in: beforeDocuments.map(doc => doc.voucherGuid) } }, options).toArray();
        const backup = Buffer.from(BSON.EJSON.stringify({ documents: beforeDocuments, rows: beforeRows }));
        if (backup.length > 12 * 1024 * 1024) throw Error('Source projection backup exceeds safe voucher size');
        await db.collection('tally_sheet_projection_backups').updateOne({ _id: `${id}:${bundle.state.SHA256}` },
          { $setOnInsert: { sourceId: id, sha256: bundle.state.SHA256, encoding: 'gzip-ejson-v1', payloadGzip: gzipSync(backup), createdAt: now } },
          { ...options, upsert: true });
      }
      if (['ITEM_REVIEW', 'IDENTITY_REVIEW'].includes(plan.status)) {
        // A changed structure must also fence the old projection. Keeping only
        // a raw snapshot would leave stale READY_TO_POST items eligible.
        for (const candidate of plan.documents || (document ? [document] : [])) {
          const locked = await db.collection('dispatch_documents').updateOne({ _id: candidate._id,
            $or: [{ writeLock: { $exists: false } }, { 'writeLock.expiresAt': { $lt: now } }] },
          { $set: { tallySheetPendingReconciliation: true, reviewHold: hold, updatedAt: now } }, options);
          if (!locked.matchedCount) throw Error('Voucher write lock changed during source reconciliation');
          for (const row of rows.filter(row => row.voucherGuid === candidate.voucherGuid)) {
            const protectedRow = row.attemptId || row.erpTransactionId || ['POSTING','POSTED','ALREADY_RECORDED','VERIFICATION_REQUIRED','SOURCE_CHANGED_AFTER_POST'].includes(row.processingState);
            const set = { tallySheetPendingReconciliation: true, tallySheetEvidence: { ...source, sourceId: id, reason: plan.reason },
              flags: [...(row.flags || []).filter(flag => flag.code !== 'tally_sheet_identity_review'),
                { code: 'tally_sheet_identity_review', severity: 'block', reason: plan.reason }] };
            if (!protectedRow) Object.assign(set, { reviewHold: hold, processingState: 'REVIEW_REQUIRED', reportOnly: true,
              version: Number(row.version || 0) + 1, proposedPayloads: [], automaticMatch: null });
            const changed = await db.collection('dispatch_lines').updateOne({ _id: row._id, processingState: row.processingState,
              version: row.version === undefined ? { $exists: false } : row.version }, { $set: set }, options);
            if (!changed.matchedCount) throw Error('Dispatch item changed during source reconciliation');
          }
        }
      }
      if (['MATCHED', 'NEW'].includes(plan.status)) {
        const guid = document?.voucherGuid || bundle.voucher.VoucherGUID;
        if (document) {
          const lock = await db.collection('dispatch_documents').updateOne({ _id: document._id,
            $or: [{ writeLock: { $exists: false } }, { 'writeLock.expiresAt': { $lt: now } }] },
          { $set: { writeLock: { attemptId: `tally-sheet:${id}`, expiresAt: new Date(Date.now() + 300000) } } }, options);
          if (!lock.matchedCount) throw Error('Voucher write lock changed during Sheet sync');
        } else {
          document = { _id: new ObjectId(), company: bundle.voucher.Company, companyKey: bundle.companyKey, voucherGuid: guid,
            voucherTypeName: bundle.voucher.Type, voucherNumber: bundle.voucher.Number, voucherDate: bundle.voucherDate, date: bundle.voucherDate,
            partyName: bundle.voucher.Party, alterId: Number(bundle.state.ALTERID), sourceKind: 'tally-sheet',
            bridgeId: 'google-sheet-import', reportOnly: true, syncMode: 'RECONCILIATION',
            documentState: bundle.isCancelled ? 'SOURCE_CANCELLED' : bundle.isOptional ? 'SOURCE_OPTIONAL' : 'RECEIVED',
            isCancelled: bundle.isCancelled, isOptional: bundle.isOptional, lines: [], reviewHold: hold, createdAt: now };
          await db.collection('dispatch_documents').insertOne(document, options);
        }
        for (const mapping of plan.lines) {
          const incoming = mapping.incoming, row = mapping.row;
          const evidence = { ...source, sourceId: id, tallyVoucherGuid: bundle.voucher.VoucherGUID,
            sourceRow: incoming.sourceRow, references: incoming.references, changes: mapping.changes, conflicts: mapping.conflicts };
          const changed = !row || mapping.changes.length || mapping.conflicts.length
            || (!mapping.protected && (bundle.isCancelled !== Boolean(row.processingState === 'SOURCE_CANCELLED') || bundle.isOptional !== Boolean(row.processingState === 'SOURCE_OPTIONAL')));
          const materialProtectedChange = mapping.protected && plan.document?.tallySheet && (mapping.conflicts.length || bundle.isCancelled || bundle.isOptional);
          const set = { tallySheetLine: incoming.index + 1, tallySheetEvidence: evidence };
          if (!mapping.protected) set.tallySheetSourceFields = incoming.fields;
          if (row && changed && !mapping.protected) {
            Object.assign(set, mapping.set, { version: Number(row.version || 0) + 1, sourcePresent: true,
              sourceFingerprint: `sheet:${bundle.state.SHA256}:${incoming.index + 1}`, reportOnly: true, syncMode: 'RECONCILIATION',
              processingState: bundle.isCancelled ? 'SOURCE_CANCELLED' : bundle.isOptional ? 'SOURCE_OPTIONAL' : 'REVIEW_REQUIRED', reviewHold: hold,
              proposedPayloads: [], automaticMatch: null, suggestedMatch: null, candidateOrders: [], erpOrderEvidence: null,
              flags: [{ code: 'tally_sheet_review', severity: 'block', reason: 'Sheet source changed; review source evidence and recheck ERP before posting.' }], updatedAt: now });
          } else if (materialProtectedChange || (mapping.protected && mapping.conflicts.length)) Object.assign(set, { tallySheetPendingReconciliation: true,
            flags: [...(row.flags || []).filter(flag => flag.code !== 'tally_sheet_changed_after_post'),
              { code: 'tally_sheet_changed_after_post', severity: 'block', reason: 'New Sheet source differs from a protected ERP record. Original fields and posting references retained.' }],
            ...(materialProtectedChange && ['POSTED','ALREADY_RECORDED'].includes(row.processingState) ? { processingState: 'SOURCE_CHANGED_AFTER_POST' } : {}), updatedAt: now });
          if (row) {
            const updated = await db.collection('dispatch_lines').updateOne({ _id: row._id, processingState: row.processingState,
              version: row.version === undefined ? { $exists: false } : row.version }, { $set: set }, options);
            if (!updated.matchedCount) throw Error('Dispatch item changed during Sheet sync');
          } else {
            const line = { _id: new ObjectId(), company: bundle.voucher.Company, companyKey: bundle.companyKey, voucherGuid: guid,
              voucherNumber: bundle.voucher.Number, voucherTypeName: bundle.voucher.Type, voucherDate: bundle.voucherDate, partyName: bundle.voucher.Party,
              lineIdentity: `sheet:${createHash('sha256').update(`${bundle.key}|${incoming.index + 1}`).digest('hex').slice(0, 24)}`,
              ...incoming.fields, ...set, sourceLineIndex: incoming.index, sourcePresent: true, version: 1, sourceKind: 'tally-sheet',
              sourceAlterId: Number(bundle.state.ALTERID), sourceFingerprint: `sheet:${bundle.state.SHA256}:${incoming.index + 1}`,
              quantityRole: incoming.quantityRole, source: sourceFields(bundle, incoming), invoiceContext: context(bundle),
              sourceOriginal: { ...incoming.fields, voucherNumber: bundle.voucher.Number, voucherDate: bundle.voucherDate, voucherTypeName: bundle.voucher.Type, partyName: bundle.voucher.Party },
              processingState: bundle.isCancelled ? 'SOURCE_CANCELLED' : bundle.isOptional ? 'SOURCE_OPTIONAL' : 'REVIEW_REQUIRED',
              reviewHold: hold, reportOnly: true, syncMode: 'RECONCILIATION', bridgeId: 'google-sheet-import',
              flags: [{ code: 'tally_sheet_review', severity: 'block', reason: 'New Sheet source awaits matching and source review.' }],
              createdAt: now, updatedAt: now, events: [{ at: now, actor, state: 'REVIEW_REQUIRED', message: 'Google Sheet source imported; no ERP request sent.' }] };
            await db.collection('dispatch_lines').insertOne(line, options);
            projectionWrites.push({ incoming, line });
          }
          if (row && changed && !mapping.protected) projectionWrites.push({ incoming, row, set });
        }
        // Update only known array positions; retain legacy IDs and all other
        // item evidence. Protected line snapshots are never overwritten.
        const docSet = { tallySheet: source, tallySheetVoucherGuid: bundle.voucher.VoucherGUID, updatedAt: now };
        for (const write of projectionWrites) {
          if (write.line) docSet[`lines.${write.incoming.index}`] = { ...write.incoming.fields, lineIdentity: write.line.lineIdentity,
            source: write.line.source, quantityRole: write.line.quantityRole };
          else for (const [field, value] of Object.entries(write.set)) if (Object.hasOwn(write.incoming.fields, field)) docSet[`lines.${write.incoming.index}.${field}`] = value;
        }
        await db.collection('dispatch_documents').updateOne({ _id: document._id }, { $set: docSet, $unset: { writeLock: '' } }, options);
      }
      const receipt = { ...source, sourceKey: bundle.key, status: plan.status, reason: plan.reason || '',
        documentId: document?._id || null, mappedVoucherGuid: document?.voucherGuid || null, updatedAt: now };
      await db.collection('tally_sheet_sync_state').updateOne({ _id: id }, { $set: receipt, $setOnInsert: { createdAt: now } }, { ...options, upsert: true });
      await db.collection('tally_sheet_sync_audit').insertOne({ sourceId: id, ...source, actor, at: now, status: plan.status,
        documentId: document?._id || null, changedRows: plan.lines.filter(line => line.changes.length).length,
        conflictRows: plan.lines.filter(line => line.conflicts.length).length, protectedRows: plan.lines.filter(line => line.protected).length,
        newRows: plan.lines.filter(line => !line.row).length, erpWrites: 0 }, options);
      outcome = { key: bundle.key, voucher: bundle.voucher.Number, status: plan.status,
        changedRows: plan.lines.filter(line => line.changes.length).length, newRows: plan.lines.filter(line => !line.row).length,
        conflictRows: plan.lines.filter(line => line.conflicts.length).length, protectedRows: plan.lines.filter(line => line.protected).length };
    }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
    return outcome;
  } finally { await session.endSession(); }
}
