import { sourceOperationMissing } from './source-operation.mjs';
export const pageOperationEligible = entry => sourceOperationMissing(entry) && !['QUEUED','RUNNING'].includes(entry.saveQueue?.status) && !entry.attemptId && ['PENDING_REVIEW','MATCHED'].includes(entry.status);
export function pageOperationUpdate(operationName, actor, note, at = new Date(), reviewerName) {
 return {
  $set: { issueResolutions: [], processType: operationName, sourceOperationMissing: true, operationConfirmedByReviewer: false, reviewed: false, status: 'PENDING_REVIEW', pageOperationReview: { operationName, actor: String(actor), note, at }, updatedAt: at },
  $unset: { selectedOperationId: '', acceptedWarnings: '', pendingWarnings: '', pendingSaveWarnings: '', pendingSaveWarningToken: '', jobNumberMatchReview: '', jobIdentityResolution: '', machineSelectionReview: '', lastValidationError: '', lastValidationReasonCode: '', autoReadiness: '' },
  $push: { resolutionHistory: { code: 'page_operation', title: 'Page operation suggestion', reviewer: String(actor), reviewerName: reviewerName || 'Unknown user (unverified)', at, remark: note, confirmedValues: { operationName }, localOnly: true }, events: { at, status: 'PENDING_REVIEW', message: `Page operation set to ${operationName}; individual row confirmation required.` } },
 };
}
