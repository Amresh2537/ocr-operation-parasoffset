export function trialReReviewUpdate(entry, actor, now = new Date()) {
  if (!entry || entry.status !== 'TRIAL_SAVED') throw new Error('Only historical TRIAL_SAVED rows can be reopened for live review.');
  if (entry.attemptId || entry.completionId) throw new Error('An ERP write exists or was attempted. Verify ERP; this row cannot be reopened.');
  // Preserve the full original trial snapshot and keep trialCompletionId on the row.
  const { trialSaveHistory, events, ...snapshot } = entry;
  return {
    $set: { status: 'PENDING_REVIEW', reviewed: false, liveReReviewAt: now, liveReReviewBy: actor, updatedAt: now },
    $unset: Object.fromEntries(['submissionKey', 'semanticKey', 'saveMode', 'savedAt', 'savedBy', 'savedByDisplayName', 'savedByNameStatus', 'reviewNote', 'reviewedBy', 'matchEvidence', 'jobNumberMatchReview', 'jobNumberMatchRequired', 'machineSelectionReview', 'acceptedWarnings', 'acceptedSaveWarnings', 'warningAcceptedAt', 'pendingWarnings', 'pendingSaveWarnings', 'pendingSaveWarningToken', 'saveWarningConfirmedAt', 'saveWarningConfirmedBy', 'duplicateBlockedReason', 'duplicateBlockedAt', 'lastValidationError', 'lastValidationAt', 'autoReadiness', 'erpPendingQuantity', 'lastValidationReasonCode', 'error', 'operationConfirmedByReviewer'].map(key => [key, ''])),
    $push: {
      trialSaveHistory: { ...snapshot, saveMode: 'trial' },
      events: { at: now, status: 'PENDING_REVIEW', actor, message: 'Historical trial save preserved. Reopened for fresh individual live ERP review; no ERP write.' },
    },
  };
}
