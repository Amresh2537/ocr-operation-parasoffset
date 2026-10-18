import { isExcludedSource } from './handled-source.mjs';
import { isCompletedWork, completedLabel } from "./completed-work.mjs";
import { rejectionReason, definiteRejection } from './erp-rejection.mjs';
import { saveBlock } from './save-eligibility.mjs';
import { storedQuantityBlock } from './quantity-guard.mjs';

export const workflowGroups = [
  { key: 'saving', label: 'Saving now', hint: 'Wait for ERP result', tone: 'saving' },
  { key: 'verify', label: 'Verify ERP', hint: 'Check an attempted write', tone: 'verify' },
  { key: 'blocked', label: 'Blocked', hint: 'Fix the reason shown', tone: 'blocked' },
  { key: 'ready', label: 'Ready to save', hint: 'Approved rows', tone: 'ready' },
  { key: 'review', label: 'To review', hint: 'Check PDF and confirm once', tone: 'review' },
  { key: 'saved', label: 'Saved in ERP', hint: 'Verified completions', tone: 'saved' },
  { key: 'closed', label: 'Excluded', hint: 'Duplicates and rejected rows', tone: 'closed' },
];
const state = (key, detail, next, action) => ({ ...workflowGroups.find(group => group.key === key), detail, next, action });

export function mappingWorkflow(entry) {
  // Durable outcomes outrank old warnings or queue history.
  if (isCompletedWork(entry)) return state('saved', `${completedLabel(entry)} · Completion ${entry.completionId || entry.existingCompletion?.completionId}`, 'View in Save Report', null);
  if (entry.status === 'SAVED' || entry.status === 'ALREADY_SAVED') return state('verify', 'Existing completion evidence is incomplete.', 'Verify ERP history before continuing.', 'verify');
  if (definiteRejection(entry)) return state('blocked', rejectionReason(entry.submissionError?.reasonCode, entry.submissionError?.validatorReason).message, 'Correct this row and confirm before resubmitting.', 'fix-rejection');
  if (entry.status === 'VERIFICATION_REQUIRED' || entry.status === 'ERP_REJECTED') return state('verify', entry.error || 'An ERP write was attempted; its outcome needs checking.', 'Verify the existing attempt before retrying.', 'verify');
  if (['PREPARING', 'QUEUED', 'RUNNING'].includes(entry.saveQueue?.status)) return state('saving', entry.saveQueue.status === 'RUNNING' ? 'ERP save is running. The result is checked automatically.' : 'This row is queued for saving.', 'Wait; you can review another row.', null);
  if (entry.attemptId || entry.status === 'SENDING') return state('verify', entry.error || 'An ERP write was attempted.', 'Verify the existing attempt before retrying.', 'verify');
  if (isExcludedSource(entry)) return state('closed', entry.duplicateBlockedReason || entry.duplicateReason || entry.ignoreReason || entry.rejectionReason || entry.error || (entry.status === 'DUPLICATE' ? 'This row already exists.' : 'Rejected by reviewer.'), 'No ERP save will be made.', null);
  if (entry.status === 'TRIAL_SAVED') return state('review', 'This is a historical trial record.', 'Prepare this row for live review.', 'live-review');
  const failure = ['BLOCKED', 'SKIPPED', 'FAILED'].includes(entry.saveQueue?.status) ? entry.saveQueue.result?.reason || entry.saveQueue.result?.message : null;
  if (failure || entry.lastValidationError || entry.duplicateBlockedReason || entry.autoReadiness?.state === 'operation_not_in_erp') return state('blocked', failure || entry.lastValidationError || entry.duplicateBlockedReason || entry.autoReadiness?.remarks?.join(' ') || 'The required operation is missing in ERP.', 'Open the row and correct the values shown.', 'review');
  if (entry.status === 'MATCHED' && entry.reviewed) {
    const blocked = saveBlock(entry);
    if (blocked) return state('blocked', blocked.reason, 'Open the row and correct the values shown.', 'review');
    const quantity = storedQuantityBlock(entry);
    return state('ready', quantity ? `${quantity.reason}. This warning is recorded on direct save.` : 'PDF reviewed and ERP mapping approved.', 'Save directly to ERP.', 'save');
  }
  return state('review', entry.autoReadiness?.remarks?.join(' ') || 'PDF data is extracted; source review is still needed.', 'Check PDF and ERP, then confirm once to save.', 'review');
}
export function workflowCounts(entries) {
  return entries.reduce((counts, entry) => { counts[mappingWorkflow(entry).key] += 1; return counts; }, Object.fromEntries(workflowGroups.map(group => [group.key, 0])));
}
export function workflowPriority(entry) {
  return workflowGroups.findIndex(group => group.key === mappingWorkflow(entry).key);
}
