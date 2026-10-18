import { isExcludedSource } from './handled-source.mjs';
import { isAlreadySaved, completedLabel } from "./completed-work.mjs";
import { reviewSelectionIssue } from './erp-review-selection.mjs';
import { groupConfirmationValid } from './group-review.mjs';
import { confirmedByName } from './review-issues.mjs';
import { jobNumberReviewBlock, identityResolutionBlock } from "./job-number-review.mjs";
import { operationSelectionRequired } from './source-operation.mjs';
export function missingSourceIdentity(entry) {
  return !(Number.isSafeInteger(Number(entry?.jobNumber)) && Number(entry.jobNumber) > 0)
    && !String(entry?.jobName || '').trim();
}

export function saveBlock(entry, { queueJobId } = {}) {
  if (!entry) return { reasonCode: 'row_not_found', reason: 'Row was not found.' };
  if (['QUEUED', 'RUNNING'].includes(entry.saveQueue?.status) && entry.saveQueue.jobId !== queueJobId) return { reasonCode: 'already_queued', reason: 'Saving... This row is already in the durable save queue.' };
  if (isExcludedSource(entry)) return { reasonCode: 'source_already_handled', reason: `Source entry is ${entry.status.toLowerCase()}; no ERP write is allowed.` };
  if (entry.status === 'TRIAL_SAVED' || (entry.trialCompletionId && !entry.liveReReviewAt)) return { reasonCode: 'already_saved_in_trial', reason: 'Re-review for live is required for this historical trial row.' };
  if (isAlreadySaved(entry)) return { reasonCode: 'already_saved_in_erp', reason: completedLabel(entry) };
  if (entry.status === 'SAVED') return { reasonCode: 'already_saved_in_erp', reason: 'Already verified in ERP.' };
  if (entry.attemptId || ['SENDING', 'VERIFICATION_REQUIRED'].includes(entry.status)) return { reasonCode: 'needs_verification', reason: 'An ERP write was attempted; verify before retrying.' };
  if (entry.groupConfirmation && !groupConfirmationValid(entry)) return { reasonCode: 'group_confirmation_invalid', reason: 'This row was edited. Confirm its current group mapping again.' };
  if (entry.duplicateBlockedReason) return { reasonCode: 'duplicate_same_operation_qty', reason: entry.duplicateBlockedReason };
  if (missingSourceIdentity(entry)) return { reasonCode: 'missing_job_name', reason: 'PDF Job Name and Job No. are both missing. Save is blocked.' };
  if ((!Number.isSafeInteger(Number(entry.jobNumber)) || Number(entry.jobNumber) <= 0) && !confirmedByName(entry)) return { reasonCode: 'missing_job_no', reason: 'PDF Job No. is missing. Check the source PDF before saving.' };
  const selectionIssue = reviewSelectionIssue(entry);
  if (selectionIssue?.code === 'job_card_missing') return { reasonCode: 'no_job_card', reason: selectionIssue.reason };
  if (operationSelectionRequired(entry)) return { reasonCode: 'operation_missing', reason: 'Operation missing. Select and confirm an ERP operation in reviewer dropdown before saving.' };
  if (selectionIssue) return { reasonCode: selectionIssue.code, reason: selectionIssue.reason };
  if (entry.pendingWarnings?.length) return { reasonCode: 'needs_confirmation', reason: entry.pendingWarnings.join(' ') };
  if (entry.status === 'MATCHED' && entry.reviewed) {
    const identityBlock = identityResolutionBlock(entry);
    if (identityBlock) return identityBlock;
    const numberBlock = jobNumberReviewBlock(entry);
    if (numberBlock) return numberBlock;
  }
  if (entry.status !== 'MATCHED' || !entry.reviewed) return { reasonCode: 'not_approved', reason: 'Row is not approved for saving.' };
  return null;
}

export const approvedSaveRows = entries => entries.filter(entry => !saveBlock(entry));
export function saveError(reasonCode, message) {
  return Object.assign(new Error(message), { reasonCode });
}
export function saveFailure(error) {
  const reason = String(error.message || error);
  const reasonCode = error.reasonCode || (error.code === 11000 || /already entered|duplicate/i.test(reason)
    ? 'duplicate_same_operation_qty' : /confirm|caution/i.test(reason) ? 'needs_confirmation' : 'save_failed');
  return { reasonCode, reason, ...(error.httpCode ? { httpCode: error.httpCode } : {}),
    ...(typeof error.code === 'string' || typeof error.code === 'number' ? { errorCode: error.code } : {}),
    ...(error.issues ? { issues: error.issues } : {}), ...(error.requiresConfirmation ? { requiresConfirmation: true, warnings: error.warnings, warningConfirmationToken: error.warningConfirmationToken, overQuantity: error.overQuantity } : {}) };
}
