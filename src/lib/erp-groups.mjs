import { reconcileCompletedWork } from './reconcile-completed-work.mjs';
import { automaticSourceIssues } from './automatic-source.mjs';
import { processingOutcome, processingSummary } from './processing-outcome.mjs';
import { ObjectId } from 'mongodb';
import { completionProjection } from './completed-work.mjs';
import { completedSummary, isCompletedWork, needsWork, resolveCompletedRows } from "./completed-work.mjs";
import { rejectionReason } from './erp-rejection.mjs';
import { createHash } from 'node:crypto';
import { groupReviewKey, groupReviewBlock, groupReviewSnapshot, groupConfirmationValid } from './group-review.mjs';
import { saveBlock } from './save-eligibility.mjs';
import { productionDuplicateKey } from './production-duplicate.mjs';
import { sourcePageComplete } from './source-page-completion.mjs';
import { productionEntryProjection } from './entry-projections.mjs';
import { loadWorkspaceEntries } from './workspace-entries.mjs';

export const groupListProjection = Object.fromEntries(['updatedAt', 'operationId', 'sectionLabel', '_id', 'fileId', 'fileName', 'jobNumber', 'jobName', 'page', 'rowIndex', 'createdAt', 'jobCardNumber', 'quantity', 'status', 'reviewed', 'groupConfirmation.reviewer', 'autoReadiness.suggestedJobCardNumber', 'saveQueue.status', 'groupReviewHolds.code', 'duplicateBlockedReason', 'selectedOperationId', 'workDate', 'shift', 'completionId', 'existingCompletion', 'savedBy', 'savedByDisplayName', 'savedByName', 'savedByUsername', 'savedAt', 'attemptId', 'sourceRow', 'rawText', 'rawHeaderText'].map(field => [field, 1]));

export async function loadGroupListEntries(db, { signal } = {}) {
  const collection = db.collection('entries');
  const savedStates = ['SAVED', 'ALREADY_SAVED'];
  const explicitShifts = ['Day', 'Night', 'day', 'night'];
  const historyProjection = Object.fromEntries(Object.entries(groupListProjection).filter(([key]) => !['rawText', 'rawHeaderText'].includes(key)));
  const batches = await Promise.all([
    loadWorkspaceEntries(collection, groupListProjection, { signal, concurrency: 3, filter: { status: { $nin: [...savedStates, 'REJECTED', 'CANCELLED', 'IGNORED', 'SUPERSEDED'] } } }),
    // Explicit stored shift is sufficient for duplicate identity. Keep compact
    // completion evidence and source positions, without historical OCR text.
    loadWorkspaceEntries(collection, historyProjection, { signal, concurrency: 2, filter: { status: { $in: savedStates }, shift: { $in: explicitShifts } } }),
    // Legacy records still need their source text for the Day/Night fallback.
    loadWorkspaceEntries(collection, groupListProjection, { signal, concurrency: 1, filter: { status: { $in: savedStates }, shift: { $nin: explicitShifts } } }),
  ]);
  const time = row => new Date(row.createdAt || 0).getTime() || 0;
  return batches.flat().sort((left, right) => time(right) - time(left) || String(right._id).localeCompare(String(left._id)));
}
export function erpGroupKey(row) {
  return groupReviewKey(row) || JSON.stringify([String(row.fileId || row.fileName || ''), ['individual'], null]);
}
export async function loadGroupSourceRows(db, key) {
  const parsed = JSON.parse(key);
  if (!Array.isArray(parsed) || typeof parsed[0] !== 'string') throw new Error('Invalid group key.');
  const file = parsed[0];
  // Group IDs use fileId when present. Avoid an unindexed filename OR branch
  // for every file-ID lookup, and do not fetch other groups' full AI evidence.
  const query = file ? ObjectId.isValid(file) ? { fileId: { $in: [new ObjectId(file), file] } }
    : { $or: [{ fileId: file }, { fileName: file }] } : {};
  const identityProjection = { _id: 1, fileId: 1, fileName: 1, jobNumber: 1, jobName: 1, jobCardNumber: 1, 'autoReadiness.suggestedJobCardNumber': 1, status: 1 };
  const identities = await db.collection('entries').find(query, { projection: identityProjection, maxTimeMS: 5000 }).toArray();
  const ids = identities.filter(row => erpGroupKey(row) === key && !['REJECTED', 'CANCELLED', 'IGNORED', 'SUPERSEDED'].includes(row.status)).map(row => row._id);
  if (!ids.length) return [];
  const local = await db.collection('entries').find({ _id: { $in: ids } }, { projection: productionEntryProjection, maxTimeMS: 5000 }).toArray();
  return local.filter(row => erpGroupKey(row) === key && !['REJECTED', 'CANCELLED', 'IGNORED', 'SUPERSEDED'].includes(row.status));
}
export async function loadGroupRows(db, key) {
  const local = await loadGroupSourceRows(db, key);
  if (!local.length) return [];
  // Unmapped rows cannot match a verified ERP completion. For mapped rows,
  // read only the relevant JC/operation history rather than every saved row.
  const pairs = new Map(local.filter(row => productionDuplicateKey(row)).map(row => {
    const pair = { jobCardNumber: Number(row.jobCardNumber), selectedOperationId: Number(row.selectedOperationId || row.operationId) };
    return [JSON.stringify(pair), pair];
  }));
  const historyQueries = [...pairs.values()].map(pair => ({
    jobCardNumber: { $in: [pair.jobCardNumber, String(pair.jobCardNumber)] },
    selectedOperationId: { $in: [pair.selectedOperationId, String(pair.selectedOperationId)] },
  }));
  const known = pairs.size ? await db.collection('entries').find({ status: { $in: ['SAVED', 'ALREADY_SAVED'] }, $or: historyQueries }, { projection: completionProjection, maxTimeMS: 5000 }).toArray() : [];
  return (await reconcileCompletedWork(db, local, known)).filter(row => erpGroupKey(row) === key);
}
const active = row => ['QUEUED', 'RUNNING'].includes(row.saveQueue?.status) || row.status === 'SENDING';
const saved = isCompletedWork;
const mappingConfirmed = row => groupConfirmationValid(row) || (!row.groupConfirmation && row.status === "MATCHED" && row.reviewed);
const hasIssue = row => row.status === 'VERIFICATION_REQUIRED' || ['DUPLICATE', 'ERP_REJECTED'].includes(row.status) || row.groupReviewHolds?.length || row.duplicateBlockedReason || ['BLOCKED', 'SKIPPED', 'CONFIRMATION_REQUIRED'].includes(row.saveQueue?.status) || groupReviewBlock(row);
const sourceOrder = (left, right) => Number(left.page || 0) - Number(right.page || 0)
  || String(left.sourceRow || '').localeCompare(String(right.sourceRow || ''), undefined, { numeric: true })
  || Number(left.rowIndex || 0) - Number(right.rowIndex || 0);
const timestamp = value => new Date(value || 0).getTime() || 0;
export function erpGroupList(rows, files = []) {
  const sourceFiles = new Map(files.map(file => [String(file._id), file]));
  const groups = new Map();
  for (const row of resolveCompletedRows(rows)) {
    if (['REJECTED', 'CANCELLED', 'IGNORED', 'SUPERSEDED'].includes(row.status)) continue;
    const key = erpGroupKey(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups].map(([key, items]) => {
    const first = [...items].sort(sourceOrder)[0];
    const source = sourceFiles.get(String(first.fileId)) || {};
    return {
      key, fileName: items[0].fileName || '', jobCardNumber: Number(items[0].jobCardNumber || items[0].autoReadiness?.suggestedJobCardNumber) || null,
      sourceJobLabel: Number(items[0].jobNumber) > 0 ? `PDF Job ${Number(items[0].jobNumber)}` : items[0].jobName ? `PDF job: ${items[0].jobName}` : 'PDF identity missing',
      individual: groupReviewKey(items[0]) === null, total: items.length,
      sourceFileId: String(first.fileId || first.fileName || ''), sourceAddedAt: timestamp(source.createdAt || first.createdAt),
      sourceModifiedAt: timestamp(source.modifiedTime), firstPage: first.page || 0, firstSourceRow: first.sourceRow || '', firstRowIndex: first.rowIndex || 0,
      pending: items.filter(needsWork).length, saved: items.filter(saved).length, completed: completedSummary(items),
      status: items.some(active) ? 'Saving' : items.every(saved) ? 'Saved' : items.some(hasIssue) ? 'Has issues' : items.some(row => row.status === 'PENDING_REVIEW' || !row.reviewed) ? 'Needs decision' : 'Confirmed',
    };
  }).filter(group => group.pending > 0 || group.saved > 0).sort((left, right) => right.sourceAddedAt - left.sourceAddedAt
    || right.sourceModifiedAt - left.sourceModifiedAt
    || (left.sourceFileId !== right.sourceFileId ? right.sourceFileId.localeCompare(left.sourceFileId) : 0)
    || sourceOrder({ page: left.firstPage, sourceRow: left.firstSourceRow, rowIndex: left.firstRowIndex }, { page: right.firstPage, sourceRow: right.firstSourceRow, rowIndex: right.firstRowIndex })
    || left.key.localeCompare(right.key, undefined, { numeric: true }));
}
export const groupReviewToken = row => `sha256:${createHash('sha256').update(groupReviewSnapshot(row)).digest('hex')}`;
export function groupRowView(row, sourceFile) {
  const rejection = row.status === 'ERP_REJECTED' ? rejectionReason(row.submissionError?.reasonCode, row.submissionError?.validatorReason) : null;
  const approvalBlock = row.status === 'MATCHED' && row.reviewed ? saveBlock(row) : null;
  const reason = rejection?.message || groupReviewBlock(row) || row.saveQueue?.result?.reason || row.saveQueue?.result?.message || row.duplicateBlockedReason || row.error || row.groupReviewHolds?.map(hold => hold.reason).join(' · ') || row.automaticProcessing?.reason || approvalBlock?.reason || '';
  const fields = ['fileName', 'page', 'sourceRow', 'sectionLabel', 'sectionTotal', 'unit', 'side', 'jobNumber', 'jobName', 'clientName', 'jobCardNumber', 'jobCardKey', 'selectedOperationId', 'actualMachineId', 'quantity', 'workDate', 'shift', 'status', 'reviewed', 'processType', 'sourceMachineName'];
  return { ...Object.fromEntries(fields.map(field => [field, row[field] ?? null])), id: String(row._id),
    autoReadiness: row.autoReadiness ? Object.fromEntries(['suggestedJobCardNumber', 'suggestedJobCardKey', 'suggestedOperationId', 'suggestedMachineId'].map(field => [field, row.autoReadiness[field]])) : {},
    reviewSnapshot: groupReviewToken(row), groupMappingConfirmed: mappingConfirmed(row),
    queueStatus: row.saveQueue?.status || null, completionId: row.completionId || null,
    automaticIssues: row.status === 'PENDING_REVIEW' && !row.reviewed ? automaticSourceIssues(row) : [],
    extractionConfidence: row.extractionConfidence ?? null, documentComplete: Array.isArray(sourceFile?.completedPages) && !sourcePageComplete(row, sourceFile) ? false : row.documentComplete ?? null,
    sourcePageComplete: sourcePageComplete(row, sourceFile),
    rejectionAttemptId: rejection ? row.attemptId : null, rejectionCode: rejection?.code || null, issue: reason, submitEligible: !groupReviewBlock(row) && mappingConfirmed(row) && !saveBlock(row),
  };
}
export async function enqueueConfirmedGroup({ db, queue, key }) {
  const rows = await loadGroupRows(db, key);
  if (!rows.length) throw new Error('Group not found. Refresh the group list.');
  const eligible = [], excluded = [];
  for (const row of rows) {
    const id = String(row._id);
    if (saved(row)) { excluded.push({ id, status: 'SAVED', completionId: row.completionId }); continue; }
    if (active(row)) { excluded.push({ id, status: row.saveQueue?.status || 'RUNNING' }); continue; }
    const reason = groupReviewBlock(row) || (!mappingConfirmed(row) ? 'Confirm the current group mapping before submitting this row.' : null);
    const block = reason ? { reasonCode: 'group_review_required', reason } : saveBlock(row);
    if (block) excluded.push({ id, status: row.status === 'ERP_REJECTED' ? 'ERP_REJECTED' : row.attemptId || row.status === 'VERIFICATION_REQUIRED' ? 'VERIFICATION_REQUIRED' : 'BLOCKED', ...block });
    else eligible.push(id);
  }
  const result = eligible.length ? await queue.enqueue(eligible, { directSave: false }) : { queued: 0, results: [] };
  const byId = new Map(rows.map(row => [String(row._id), row]));
  const outcomes = [...result.results, ...excluded].map(result => processingOutcome(byId.get(result.id), result, 'save'));
  return { ...result, results: outcomes, summary: processingSummary(outcomes), total: rows.length, blocked: excluded.filter(row => row.status === 'BLOCKED').length };
}
