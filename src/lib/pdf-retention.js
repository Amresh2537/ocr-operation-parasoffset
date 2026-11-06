import "server-only";
import { randomUUID } from 'node:crypto';
import { isCompletedWork } from './completed-work.mjs';
import { productionDuplicateKey, localShift, findErpDuplicate } from './production-duplicate.mjs';
import { acquireExtractionLock, releaseExtractionLock } from './auto-extraction.mjs';
import { erpRequest } from './erp';
import { sourceFingerprint } from './duplicate-detection';

// Keep completion receipts and duplicate identities in their existing rows.
// Only expendable OCR/search payloads are removed; Drive originals are untouched.
const DISCARD_ENTRY = ['autoReadiness', 'savePrevalidation', 'rawText', 'rawHeaderText', 'sourceSnapshot', 'sourceOriginal', 'aiRawOutput', 'modelResponse', 'extractionResult', 'erpCandidates', 'candidateOrders', 'candidates', 'fmsEntryLookup', 'jobCardLookup', 'cardCandidates', 'operationCandidates', 'documentWarnings'];
const KEEP_FILE = new Set(('_id driveFileId name mimeType size modifiedTime sourceLink contentHash contentMd5 sourceSignature entryCount totalPages completedPages documentComplete extractionMode extractionRunId pageCount pageCountVerifiedAt sourcePageCount sourcePageCountEvidence extractorVersion status createdAt updatedAt suppliedJsonOnly sourceDocument storageCompactedAt storageCompactionVersion retentionVerifiedAt retentionRowCount retentionCheckedAt').split(' '));
const removedFields = (document, keep) => Object.fromEntries(Object.keys(document).filter(key => !keep.has(key)).map(key => [key, '']));
const completionId = row => row.status === 'ALREADY_SAVED' ? row.existingCompletion?.completionId : row.completionId;

export function pdfRetentionEligible(file, rows) {
  if (!file || file.storageCompactedAt || file.status !== 'EXTRACTED' || file.documentComplete !== true || !file.contentHash || !file.driveFileId) return false;
  if (!rows.length || Number(file.entryCount) !== rows.length || file.duplicateSources?.length || Number(file.duplicateCount || 0)) return false;
  if (file.suppliedJsonOnly === true) {
    if (!file.sourceDocument || !Number.isSafeInteger(file.sourcePageCount) || file.sourcePageCount < 1
      || !['stored-verified-metadata', 'reviewer-confirmed'].includes(file.sourcePageCountEvidence)
      || rows.some(row => !Number.isInteger(row.page) || row.page < 1 || row.page > file.sourcePageCount)) return false;
  } else if (file.extractionMode === 'page-checkpoint-v1' || Array.isArray(file.completedPages)) {
    const pages = new Set(file.completedPages || []);
    if (!Number.isSafeInteger(file.totalPages) || file.totalPages < 1 || pages.size !== file.totalPages
      || [...pages].some(page => !Number.isInteger(page) || page < 1 || page > file.totalPages)) return false;
  }
  return rows.every(row => isCompletedWork(row) && productionDuplicateKey(row) && row.saveMode !== 'trial');
}

function snapshot(file, rows) {
  return JSON.stringify({ file: { ...file, retentionCheckedAt: undefined }, rows: [...rows].sort((a, b) => String(a._id).localeCompare(String(b._id))) });
}

function completionVerified(row, detail) {
  if (detail?.code !== 200 || !Array.isArray(detail.body?.completions)) return false;
  const records = detail.body.completions.filter(item => String(item.id) === String(completionId(row)));
  if (records.length !== 1) return false;
  const found = findErpDuplicate(records, { ...row, selectedOperationId: row.selectedOperationId || row.operationId });
  if (!found || found.duplicateDateUnverified || found.duplicateShiftUnverified) return false;
  const machine = row.payload?.actualMachineId ?? row.actualMachineId;
  if (machine && Number(found.actualMachineId) !== Number(machine)) return false;
  if (row.status === 'SAVED' && row.attemptId && !String(found.remarks || '').includes(row.attemptId)) return false;
  return true;
}

export async function compactVerifiedPdf(db, fileId, { readOperation = operationId => erpRequest('GET', `/api/schedule/operations/${operationId}`) } = {}) {
  if (!fileId) return { compacted: false, reason: 'no_file' };
  const file = await db.collection('files').findOne({ _id: fileId });
  if (!file || file.storageCompactedAt || file.status !== 'EXTRACTED' || file.documentComplete !== true) return { compacted: false, reason: 'not_complete' };
  const rows = await db.collection('entries').find({ fileId }).toArray();
  if (!pdfRetentionEligible(file, rows)) return { compacted: false, reason: 'rows_unresolved' };
  if (await db.collection('pdf_extraction_locks').findOne({ _id: 'queue', expiresAt: { $gt: new Date() } })) return { compacted: false, reason: 'extraction_busy' };
  // Do not hold the OCR queue while waiting for remote ERP responses. The
  // extraction lock and source snapshot are checked again before any cleanup.
  const operations = new Map();
  for (const row of rows) {
    const operationId = row.selectedOperationId || row.operationId;
    if (!operations.has(operationId)) operations.set(operationId, await readOperation(operationId));
    if (!completionVerified(row, operations.get(operationId))) return { compacted: false, reason: 'erp_not_verified' };
  }
  const owner = `retention:${randomUUID()}`;
  if (!(await acquireExtractionLock(db, owner))) return { compacted: false, reason: 'extraction_busy' };
  try {
    const session = db.client.startSession();
    try {
      return await session.withTransaction(async () => {
        const options = { session };
        const currentFile = await db.collection('files').findOne({ _id: fileId }, options);
        const currentRows = await db.collection('entries').find({ fileId }, options).toArray();
        if (!pdfRetentionEligible(currentFile, currentRows) || snapshot(currentFile, currentRows) !== snapshot(file, rows)) return { compacted: false, reason: 'source_changed' };
        const now = new Date();
        const updates = currentRows.map(row => {
          const shift = localShift(row);
          return { updateOne: { filter: { _id: row._id, status: row.status }, update: {
              $unset: Object.fromEntries(DISCARD_ENTRY.filter(key => key in row).map(key => [key, ''])),
              $set: { shift, sourceFingerprint: row.sourceFingerprint || sourceFingerprint(row), storageCompactedAt: now, storageCompactionVersion: 1 },
          } } };
        });
        const compacted = await db.collection('entries').bulkWrite(updates, { ...options, ordered: true });
        if (compacted.matchedCount !== currentRows.length) throw new Error('PDF rows changed during cleanup. Transaction rolled back.');
        // Checkpoints no longer need to retain the full extracted document.
        await db.collection('pdf_extraction_pages').deleteMany({ fileId }, options);
        // Retain cost/token/accounting metadata; remove OCR output copies only.
        await db.collection('ai_usage').updateMany({ fileId: String(fileId) }, {
          $unset: { parsedResult: '', rawOutput: '' }, $set: { sourceCompactedAt: now },
        }, options);
        const retained = await db.collection('files').updateOne({ _id: fileId }, {
          $unset: removedFields(currentFile, KEEP_FILE),
          $set: { storageCompactedAt: now, storageCompactionVersion: 1, retentionVerifiedAt: now, retentionRowCount: currentRows.length },
        }, options);
        if (retained.matchedCount !== 1) throw new Error('PDF duplicate-prevention marker could not be saved. Transaction rolled back.');
        return { compacted: true, rows: currentRows.length };
      }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' }, maxCommitTimeMS: 10000 });
    } finally { await session.endSession(); }
  } finally { await releaseExtractionLock(db, owner); }
}

// Cleanup failure must never turn a verified ERP save into an apparent failure.
export async function compactVerifiedPdfSafely(db, fileId) {
  try { return await compactVerifiedPdf(db, fileId); }
  catch (error) {
    console.error(JSON.stringify({ event: 'pdf_retention_deferred', fileId: String(fileId), name: error.name }));
    return { compacted: false, reason: 'cleanup_deferred' };
  }
}

export async function compactPendingPdfs(db) {
  const files = await db.collection('files').find({ status: 'EXTRACTED', documentComplete: true, $or: [{ storageCompactedAt: { $exists: false } }, { storageCompactedAt: null }] }, { projection: { _id: 1 } }).sort({ retentionCheckedAt: 1, updatedAt: 1 }).limit(3).toArray();
  for (const file of files) {
    await compactVerifiedPdfSafely(db, file._id);
    await db.collection('files').updateOne({ _id: file._id }, { $set: { retentionCheckedAt: new Date() } });
  }
}
