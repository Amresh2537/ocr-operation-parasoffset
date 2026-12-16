import { isExcludedSource } from './handled-source.mjs';
import { findErpDuplicate, localShift, productionDuplicateKey } from './production-duplicate.mjs';
import { savedUserLabel, savedUserName } from './saved-user-display.mjs';

export function isAlreadySaved(row) {
  return row.status === 'ALREADY_SAVED' && row.existingCompletion?.verified === true
    && Boolean(row.existingCompletion.completionId)
    && row.existingCompletion.key === productionDuplicateKey(row);
}
export const isCompletedWork = row => (row.status === 'SAVED' && Boolean(row.completionId)) || isAlreadySaved(row);
export const needsWork = row => !isCompletedWork(row) && !isExcludedSource(row);
export const completionProjection = Object.fromEntries(['updatedAt', 'operationId', 'sectionLabel', '_id', 'fileId', 'fileName', 'jobCardNumber', 'selectedOperationId', 'quantity', 'workDate', 'shift', 'shiftDefaultedToDay', 'status', 'completionId', 'savedAt', 'savedBy', 'savedByDisplayName', 'savedByName', 'savedByUsername', 'existingCompletion', 'attemptId', 'saveQueue.status', 'reviewed', 'page', 'sourceRow', 'rowIndex', 'jobName', 'jobNumber', 'actualMachineId', 'rawText', 'rawHeaderText'].map(field => [field, 1]));
export function completedSummary(rows) {
  const completed = rows.filter(isCompletedWork);
  const references = new Map();
  for (const row of completed) {
    const evidence = isAlreadySaved(row) ? row.existingCompletion : row;
    const key = `${row.jobCardNumber}:${row.selectedOperationId}:${evidence.completionId}`;
    if (!references.has(key) || row.status === 'SAVED') references.set(key, { id: String(row._id || row.id),
      completionId: evidence.completionId, savedBy: savedUserLabel(evidence), savedAt: evidence.savedAt,
      fileName: row.fileName, page: row.page, jobCardNumber: row.jobCardNumber, quantity: row.quantity });
  }
  const records = [...references.values()].sort((a, b) => (Date.parse(b.savedAt) || 0) - (Date.parse(a.savedAt) || 0));
  return { rows: completed.length, count: records.length, authors: [...new Set(records.map(row => row.savedBy))], records: records.slice(0, 50) };
}

export function existingCompletion(candidate, duplicate) {
  const key = productionDuplicateKey(candidate);
  if (!key || !duplicate) return null;
  if (isAlreadySaved(duplicate)) return duplicate.existingCompletion.key === key ? duplicate.existingCompletion : null;
  const local = duplicate.status === 'SAVED' && duplicate.completionId && productionDuplicateKey(duplicate) === key;
  const erp = !duplicate._id && duplicate.id && findErpDuplicate([duplicate], candidate);
  if (!local && (!erp || erp.duplicateDateUnverified || erp.duplicateShiftUnverified)) return null;
  const creator = duplicate.createdByUser || (typeof duplicate.createdBy === 'object' ? duplicate.createdBy : null);
  const savedByDisplayName = savedUserName(duplicate) || savedUserName({
    savedByDisplayName: duplicate.createdByName || duplicate.createdByUsername || duplicate.userName || creator?.displayName || creator?.username || creator?.name,
    savedBy: typeof duplicate.createdBy === 'string' ? duplicate.createdBy : duplicate.recordedBy,
  });
  return { verified: true, key, completionId: local ? duplicate.completionId : duplicate.id,
    sourceEntryId: duplicate._id ? String(duplicate._id) : null,
    savedAt: duplicate.savedAt || duplicate.createdAt || duplicate.recordedAt || null,
    savedBy: duplicate.savedBy || creator?.userId || duplicate.createdByUserId || duplicate.userId || null,
    savedByDisplayName: savedByDisplayName || null,
    workDate: String(candidate.workDate).slice(0, 10), shift: localShift(candidate),
  };
}
export function completedLabel(row) {
  const evidence = isAlreadySaved(row) ? row.existingCompletion : row;
  return `Already saved by ${savedUserLabel(evidence)}`;
}

// Also resolves historical blocked copies from stored verified evidence. No ERP
// calls or guesses from warning strings, current user, date, or unknown shifts.
export function resolveCompletedRows(rows, savedRows = rows) {
  const known = new Map();
  for (const row of savedRows) {
    if (!isCompletedWork(row)) continue;
    const key = productionDuplicateKey(row);
    if (key && (!known.has(key) || row.status === 'SAVED')) known.set(key, row);
  }
  return rows.map(row => {
    if (isCompletedWork(row) || row.attemptId || ['SENDING', 'VERIFICATION_REQUIRED', 'ERP_REJECTED', 'IGNORED', 'CANCELLED', 'DUPLICATE', 'REJECTED', 'SUPERSEDED', 'TRIAL_SAVED'].includes(row.status)
      || ['PREPARING', 'QUEUED', 'RUNNING'].includes(row.saveQueue?.status)) return row;
    const duplicate = known.get(productionDuplicateKey(row));
    if (!duplicate || String(duplicate._id || duplicate.id) === String(row._id || row.id)) return row;
    const reference = existingCompletion(row, duplicate);
    return reference ? { ...row, status: 'ALREADY_SAVED', existingCompletion: reference } : row;
  });
}
export async function recordAlreadySaved(db, row, candidate, duplicate, { jobNumberCorrection = null } = {}) {
  const reference = existingCompletion(candidate, duplicate);
  if (!reference) return null;
  const now = new Date();
  const changed = await db.collection('entries').updateOne({ _id: row._id,
    status: { $in: ['MATCHED', 'PENDING_REVIEW'] }, updatedAt: row.updatedAt,
    attemptId: { $exists: false },
  }, { $set: { status: 'ALREADY_SAVED', existingCompletion: reference,
    ...(jobNumberCorrection ? { jobNumber: candidate.jobNumber, localJobNumber: candidate.localJobNumber, originalSource: candidate.originalSource } : {}),
    jobCardNumber: candidate.jobCardNumber, selectedOperationId: candidate.selectedOperationId,
    quantity: candidate.quantity, workDate: candidate.workDate, shift: localShift(candidate),
    duplicateBlockedAt: now, updatedAt: now,
  }, $unset: { error: '', duplicateBlockedReason: '', lastValidationError: '', lastValidationReasonCode: '',
    pendingWarnings: '', pendingSaveWarnings: '', pendingSaveWarningToken: '', pendingSaveWarningIssuedAt: '' },
  $push: { ...(jobNumberCorrection ? { resolutionHistory: jobNumberCorrection } : {}), events: { at: now, status: 'ALREADY_SAVED', completionId: reference.completionId,
    sourceEntryId: reference.sourceEntryId, message: 'Existing ERP completion verified; no new write.' } } });
  if (!changed.modifiedCount) throw Object.assign(new Error('Row changed while checking its existing completion. Refresh before continuing.'), { reasonCode: 'row_changed', status: 409 });
  return { status: 'ALREADY_SAVED', completionId: reference.completionId, existingCompletion: reference,
    message: completedLabel({ ...candidate, status: 'ALREADY_SAVED', existingCompletion: reference }), reasonCode: 'already_saved_in_erp' };
}
