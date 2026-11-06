import { ObjectId } from 'mongodb';
import { importCoverage } from './production-view.mjs';
import { isExcludedSource } from './handled-source.mjs';

export const protectedImportStatuses = ['MATCHED', 'SENDING', 'VERIFICATION_REQUIRED', 'SAVED', 'ALREADY_SAVED', 'TRIAL_SAVED', 'ERP_REJECTED', 'IGNORED', 'CANCELLED', 'REJECTED', 'SUPERSEDED', 'DUPLICATE'];
export const isProtectedImportRow = row => protectedImportStatuses.includes(row.status) || Boolean(row.attemptId || row.completionId || row.trialCompletionId);
export const processCounts = rows => rows.reduce((counts, row) => {
  const process = row.processType || 'Operation missing';
  counts[process] = (counts[process] || 0) + 1;
  return counts;
}, {});
const location = row => `${row.page}|${row.sourceRow}`;
const protectedSummary = row => ({ id: String(row._id), page: row.page, sourceRow: row.sourceRow, jobName: row.jobName, quantity: row.quantity, status: row.status, completionId: row.completionId || null, trialCompletionId: row.trialCompletionId || null });

export async function prepareSuppliedImport(db, documents, input) {
  const { fileIds, sourceChecks = {}, preserveProtectedIds = {} } = input;
  if (!fileIds || documents.some(document => !ObjectId.isValid(fileIds[document.fileName] || ''))) throw new Error('Explicit source PDF selection is required for every JSON document.');
  const ids = documents.map(document => fileIds[document.fileName]);
  if (new Set(ids).size !== ids.length) throw new Error('Each JSON document must use a distinct source PDF.');
  const plans = [];
  for (const document of documents) {
    const file = await db.collection('files').findOne({ _id: new ObjectId(fileIds[document.fileName]) });
    if (file?.storageCompactedAt) throw new Error('This PDF is verified in ERP and its OCR data was cleaned. Supplied JSON cannot replace it; use a new source version.');
    if (['EXTRACTING', 'IGNORED', 'CANCELLED', 'REJECTED', 'DUPLICATE'].includes(file?.status)) throw new Error('This PDF is processing or already handled. Supplied JSON cannot replace it.');
    if (!file?.driveFileId) throw new Error(`Selected source PDF is missing a Drive ID: ${document.fileName}.`);
    const expectedPages = Math.max(...document.entries.map(row => row.page));
    const check = sourceChecks[document.fileName];
    const persistedPages = file.pageCountVerifiedAt ? file.pageCount : null;
    const sourcePages = persistedPages || (check?.confirmed === true ? check.pageCount : null);
    if (sourcePages !== expectedPages || check?.rowCount !== document.entries.length) throw new Error(`Page/row count verification required for ${file.name}: expected ${expectedPages} pages / ${document.entries.length} JSON rows. Import stopped.`);
    const previous = await db.collection('entries').find({ fileId: file._id }).toArray();
    const protectedRows = previous.filter(isProtectedImportRow);
    const approved = new Set(preserveProtectedIds[document.fileName] || []);
    const unapproved = protectedRows.filter(row => !isExcludedSource(row) && !approved.has(String(row._id)));
    const conflicts = protectedRows.filter(row => {
      if (isExcludedSource(row)) return false;
      const matches = document.entries.filter(entry => location(entry) === location(row));
      return matches.length !== 1 || matches[0].quantity !== row.quantity;
    });
    plans.push({ document, file, previous, protectedRows, status: conflicts.length ? 'PROTECTED_CONFLICT' : unapproved.length ? 'PROTECTED_CONFIRMATION_REQUIRED' : 'READY', sourcePages, pageCountEvidence: persistedPages ? 'stored-verified-metadata' : 'reviewer-confirmed', conflicts: conflicts.map(protectedSummary) });
  }
  return plans;
}

function coverageRows(plan, loaded, protectedRows = plan.protectedRows) {
  // Approved protected records retain their legacy raw section metadata. Compare
  // their manifest location through the exact page/source-row/qty match verified
  // in preflight, without changing any protected record fields.
  const protectedIds = new Set(protectedRows.map(row => String(row._id)));
  return loaded.map(row => {
    if (!protectedIds.has(String(row._id))) return row;
    const matches = plan.document.entries.filter(source => location(source) === location(row) && (isExcludedSource(row) || source.quantity === row.quantity));
    return matches.length === 1 ? matches[0] : row;
  });
}

export function suppliedImportReport(plan, loaded = plan.previous) {
  return { ...importCoverage(plan.document, coverageRows(plan, loaded)), sourceDocument: plan.document.fileName, fileName: plan.file.name, fileId: String(plan.file._id), expectedPages: plan.sourcePages, pageCountEvidence: plan.pageCountEvidence, expectedProcesses: processCounts(plan.document.entries), storedProcesses: processCounts(loaded), protectedRows: plan.protectedRows.map(protectedSummary), conflicts: plan.conflicts, status: plan.status };
}

export async function commitSuppliedImport(db, plan, makeEntry, version, signatureFor) {
  if (plan.status !== 'READY') return suppliedImportReport(plan);
  const session = db.client.startSession();
  let report;
  try {
    await session.withTransaction(async () => {
      // The snapshot and all replacement writes share one transaction. A review
      // or save racing this import produces a conflict rather than a lost row.
      const files = db.collection('files'), entries = db.collection('entries');
      const currentFile = await files.findOne({ _id: plan.file._id }, { session });
      if (currentFile?.storageCompactedAt) throw new Error('This PDF was completed and cleaned after preflight. Import stopped; use a new source version.');
      if (['EXTRACTING', 'IGNORED', 'CANCELLED', 'REJECTED', 'DUPLICATE'].includes(currentFile?.status)) throw new Error('Document is processing or already handled; import stopped.');
      if (String(currentFile?.driveFileId) !== String(plan.file.driveFileId)) throw new Error('Source PDF changed; run import preflight again.');
      const previous = await entries.find({ fileId: plan.file._id }, { session }).toArray();
      const protectedRows = previous.filter(isProtectedImportRow);
      if (previous.length !== plan.previous.length || previous.some(row => !plan.previous.some(prior => String(prior._id) === String(row._id) && String(prior.updatedAt) === String(row.updatedAt) && prior.status === row.status))) throw new Error('Rows changed after preflight; refresh and confirm again.');
      const now = new Date();
      const backup = await db.collection('import_backups').insertOne({ file: currentFile, entries: previous, sourceDocument: plan.document.fileName, createdAt: now, reason: 'before supplied JSON replacement' }, { session });
      const preservedLocations = new Set(protectedRows.map(location));
      const usedIndexes = new Set(protectedRows.map(row => row.rowIndex));
      let nextIndex = 0;
      const replacements = plan.document.entries.filter(row => !preservedLocations.has(location(row))).map(row => {
        while (usedIndexes.has(nextIndex)) nextIndex += 1;
        return makeEntry(row, nextIndex++, now);
      });
      const removableIds = previous.filter(row => !isProtectedImportRow(row)).map(row => row._id);
      if (removableIds.length) await entries.deleteMany({ _id: { $in: removableIds } }, { session });
      if (replacements.length) await entries.insertMany(replacements, { session });
      const loaded = await entries.find({ fileId: plan.file._id }, { session }).toArray();
      const coverage = importCoverage(plan.document, coverageRows(plan, loaded, protectedRows));
      if (coverage.loaded !== coverage.expected || coverage.missing.length || coverage.extra.length) throw new Error('Stored row count/location mismatch. Import rolled back.');
      await files.updateOne({ _id: plan.file._id }, { $set: { ...(plan.contentHash ? { contentHash: plan.contentHash } : {}), status: 'EXTRACTED', error: null, entryCount: loaded.length, documentComplete: plan.document.complete, warnings: plan.document.warnings, sourceDocument: plan.document.fileName, sourceSignature: signatureFor(loaded), suppliedJsonOnly: true, sourcePageCount: plan.sourcePages, sourcePageCountEvidence: plan.pageCountEvidence, extractorVersion: version, preExtractedImportedAt: now, lastImportBackupId: backup.insertedId, updatedAt: now } }, { session });
      report = { ...suppliedImportReport(plan, loaded), status: 'IMPORTED', rows: replacements.length, preserved: protectedRows.length, backupId: String(backup.insertedId) };
    });
    return report;
  } finally { await session.endSession(); }
}
