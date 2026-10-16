import { resolutionSnapshot } from './review-issues.mjs';
export async function updateRowAnnotation({ entries, id, actor, remark, jobNumber, issueCode = 'remark_update', now = new Date() }) {
  if (String(remark || '').trim().length < 8 || String(remark).length > 1000) throw new Error('Enter a remark of 8–1000 characters.');
  if (jobNumber != null && (!Number.isSafeInteger(jobNumber) || jobNumber <= 0)) throw new Error('Enter a valid Job No.');
  const row = await entries.findOne({ _id: id });
  if (!row) throw new Error('Row not found.');
  if (['QUEUED', 'RUNNING'].includes(row.saveQueue?.status) || ['SENDING', 'VERIFICATION_REQUIRED'].includes(row.status)) throw new Error('Verify ERP or wait for the queue before updating this record.');
  const record = { code: issueCode, title: jobNumber != null ? 'Job No / remark update' : 'Remark update', remark: remark.trim(), reviewer: String(actor.id), reviewerName: actor.name || 'Unknown user (unverified)', at: now, confirmedValues: { jobNumber: jobNumber ?? row.localJobNumber ?? row.jobNumber }, snapshot: resolutionSnapshot(row), localOnly: true };
  // Preserve the immutable ERP payload and original identity for saved rows.
  const saved = ['SAVED', 'ALREADY_SAVED', 'TRIAL_SAVED'].includes(row.status) || Boolean(row.attemptId);
  const changes = { localReviewRemark: record.remark, updatedAt: now, ...(jobNumber != null ? { localJobNumber: jobNumber } : {}) };
  const unset = {};
  if (!saved && row.groupConfirmation) Object.assign(changes, { reviewed: false, status: 'PENDING_REVIEW' });
  if (!saved && jobNumber != null && jobNumber !== row.jobNumber) {
    Object.assign(changes, { jobNumber, issueResolutions: [], reviewed: false, status: 'PENDING_REVIEW', jobCardNumber: null, jobCardKey: null, selectedOperationId: null, actualMachineId: null });
    for (const field of ['autoReadiness', 'groupConfirmation', 'groupReviewHolds', 'jobNumberMatchReview', 'jobIdentityResolution', 'machineSelectionReview', 'savePrevalidation', 'pendingWarnings', 'pendingSaveWarnings', 'pendingSaveWarningToken', 'pendingSaveWarningIssuedAt', 'saveQueue']) unset[field] = '';
  }
  const result = await entries.updateOne({ _id: id, updatedAt: row.updatedAt, status: row.status, 'saveQueue.status': { $nin: ['QUEUED', 'RUNNING'] } }, { $set: changes, ...(Object.keys(unset).length ? { $unset: unset } : {}), $push: { resolutionHistory: record } });
  if (!result.modifiedCount) throw new Error('Row changed. Refresh and retry.');
  return { message: 'Local remark history updated.', localOnly: true };
}
