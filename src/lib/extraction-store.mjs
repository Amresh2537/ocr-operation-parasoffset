import { isExcludedSource } from './handled-source.mjs';
import { sourceFingerprint } from './duplicate-detection.js';
import { rowIdentity } from './row-identity.mjs';

const PROTECTED_STATUSES = new Set(['MATCHED', 'SENDING', 'VERIFICATION_REQUIRED', 'SAVED', 'ALREADY_SAVED', 'TRIAL_SAVED']);
const protectedRow = row => PROTECTED_STATUSES.has(row.status) || isExcludedSource(row) || row.sectionTotal || row.aggregatedIntoEntryId || row.attemptId || row.trialCompletionId
  || ['PREPARING', 'QUEUED', 'RUNNING'].includes(row.saveQueue?.status);

// No provider calls inside the transaction: MongoDB may retry this callback.
// Replica-set/sharded MongoDB is required; never fall back to destructive writes.
export async function persistExtraction(db, { fileId, claimId, preparedEntries, filePatch, duplicateFileId, pageScope, partialPage = false }) {
  const session = db.client.startSession();
  try {
    return await session.withTransaction(async () => {
      const options = { session };
      const files = db.collection('files');
      const entries = db.collection('entries');
      const claim = { _id: fileId, status: 'EXTRACTING', extractionClaimId: claimId };
      const file = await files.findOne(claim, options);
      if (!file) throw Object.assign(new Error('Extraction ownership changed. Refresh before retrying.'), { status: 409 });
      const oldRows = await entries.find({ fileId }, options).toArray();
      // Checkpoints never replace other pages. An incomplete page is additive:
      // retain all previous rows and deduplicate new rows by physical locator.
      const protectedRows = oldRows.filter(row => protectedRow(row) || (pageScope != null && (Number(row.page) !== pageScope || partialPage)));
      const fingerprints = new Set(protectedRows.map(row => row.sourceFingerprint || sourceFingerprint(row)));
      const locators = new Set(protectedRows.map(rowIdentity));
      const replaceable = preparedEntries.filter(row => {
        if (fingerprints.has(row.fingerprint) || locators.has(rowIdentity({ ...row.entry, fileId }))) return false;
        // Models can repeat an identical row in one response. Deduplicate the
        // current batch too; the fingerprint includes the physical locator.
        fingerprints.add(row.fingerprint);
        locators.add(rowIdentity({ ...row.entry, fileId }));
        return true;
      });
      const reserved = new Set(protectedRows.map(row => row.rowIndex));
      // A newly discovered row may occupy an old protected row's array position.
      // Preserve saved identities and give that new row a free storage index.
      const occupied = new Set([...reserved, ...replaceable.map(row => row.rowIndex)]);
      let nextIndex = Math.max(-1, ...occupied) + 1;
      const now = new Date();
      // Retain links on the upload record instead of creating duplicate entries.
      const duplicateSources = [...new Map([...(file.duplicateSources || []), ...replaceable.filter(row => row.duplicateReason).map(row => ({
        fingerprint: row.fingerprint, entryId: row.duplicate?._id || null,
        fileId: row.duplicate?.fileId || duplicateFileId || null,
        previousAction: row.duplicate?.status || null, reason: row.duplicateReason,
      }))].map(source => [source.fingerprint, source])).values()];
      const documents = replaceable.filter(row => !row.duplicateReason).map(({ entry, rowIndex, fingerprint, duplicate, duplicateReason }) => ({
        ...entry, fileId, driveFileId: file.driveFileId, fileName: file.name,
        rowId: rowIdentity({ ...entry, fileId }),
        rowIndex: reserved.has(rowIndex) ? nextIndex++ : rowIndex,
        extractorVersion: filePatch.extractorVersion, documentComplete: filePatch.documentComplete,
        ...(pageScope != null ? { sourcePageComplete: !partialPage } : {}),
        documentWarnings: filePatch.warnings, originalSource: entry, extractedQuantity: entry.quantity,
        sourceFingerprint: fingerprint, status: duplicateReason ? 'DUPLICATE' : 'PENDING_REVIEW',
        duplicateReason, duplicateOfEntryId: duplicate?._id || null,
        duplicateOfFileId: duplicate?.fileId || duplicateFileId || null,
        reviewed: false, createdAt: now, updatedAt: now,
      }));
      await entries.deleteMany({ fileId, _id: { $nin: protectedRows.map(row => row._id) } }, options);
      if (documents.length) await entries.insertMany(documents, options);
      const duplicateCount = duplicateSources.length + protectedRows.filter(row => row.status === 'DUPLICATE').length;
      const allDuplicate = filePatch.documentComplete && !protectedRows.length && !documents.length && duplicateCount > 0;
      const result = await files.updateOne(claim, {
        $set: { ...filePatch, entryCount: protectedRows.length + documents.length, duplicateCount, duplicateSources,
          ...(allDuplicate ? { status: 'DUPLICATE', error: 'This machine register was already uploaded.' } : {}) },
        $unset: { extractionClaimId: '' },
      }, options);
      if (!result.matchedCount) throw Object.assign(new Error('Extraction ownership changed.'), { status: 409 });
      if (pageScope != null && filePatch.documentComplete) {
        await entries.updateMany({ fileId }, { $set: { documentComplete: true, documentWarnings: filePatch.warnings } }, options);
      }
      if (pageScope != null && !partialPage) {
        await entries.updateMany({ fileId, page: pageScope }, { $set: { sourcePageComplete: true } }, options);
      }
      return { protectedCount: protectedRows.length, replacementCount: documents.length, duplicateCount, allDuplicate };
    }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' }, maxCommitTimeMS: 10_000 });
  } finally {
    await session.endSession();
  }
}
