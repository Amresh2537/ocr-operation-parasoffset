import { recordAlreadySaved } from './completed-work.mjs';
import { createPrevalidation } from './save-prevalidation.mjs';
import { productionDuplicateKey, duplicateMessage, findMongoDuplicate } from './production-duplicate.mjs';
import { rowIssues, stampResolutions, resolutionSnapshot } from './review-issues.mjs';
import { sourceWarnings } from './source-warnings.mjs';

// Both explicit bulk review and automatic group matching persist the evidence
// required by the existing individual save path. No ERP writes in this helper.
export async function approveBatchRow({ db, row, source, actor, reviewNote, assess, semanticKey, automatic = false }) {
  const { canonical, warnings, selectedCard } = await assess(source, { freshOperations: true, confirmJobNumberMatch: automatic });
  const cautions = [...new Set([...warnings, ...sourceWarnings(row)])];
  if (cautions.length) throw Object.assign(new Error(cautions.join('; ')), { reasonCode: 'needs_confirmation', warnings: cautions });
  const candidate = { ...row, ...canonical };
  const problems = rowIssues(candidate, { card: selectedCard }).filter(problem => problem.severity !== 'INFO');
  // Alias mismatches are resolved only after validateMatch has checked the
  // deterministic machine mapping. Ambiguous dates/operations never auto-pass.
  const allowed = new Set(['machine_missing', 'lamination_machine', ...(automatic ? ['job_number_match'] : [])]);
  const outstanding = problems.filter(problem => !allowed.has(problem.code));
  if (outstanding.length) throw Object.assign(new Error(outstanding[0].reason), { reasonCode: outstanding[0].code, issues: outstanding });
  const entries = db.collection('entries');
  const key = productionDuplicateKey(candidate);
  if (!key) throw Object.assign(new Error('Duplicate identity is incomplete.'), { reasonCode: 'incomplete_duplicate_key' });
  const duplicate = findMongoDuplicate(await entries.find({ _id: { $ne: row._id }, jobCardNumber: canonical.jobCardNumber, selectedOperationId: canonical.selectedOperationId, quantity: canonical.quantity, workDate: canonical.workDate, status: { $in: ['MATCHED', 'SENDING', 'VERIFICATION_REQUIRED', 'SAVED', 'ERP_REJECTED'] } }).toArray(), candidate);
  if (duplicate) {
    const already = await recordAlreadySaved(db, row, candidate, duplicate);
    if (already) return already;
    throw Object.assign(new Error(duplicateMessage(duplicate, candidate)), { reasonCode: 'duplicate_same_operation_qty' });
  }
  if (await entries.findOne({ _id: { $ne: row._id }, semanticKey: semanticKey(candidate), status: { $nin: ['REJECTED', 'SUPERSEDED', 'TRIAL_SAVED'] } })) throw Object.assign(new Error('Duplicate production row already exists in this batch or queue.'), { reasonCode: 'duplicate_same_operation_qty' });
  const now = new Date();
  const issueResolutions = stampResolutions(problems, problems.map(problem => ({ code: problem.code, confirmed: true, remark: reviewNote })), candidate, actor, now);
  const changes = { ...canonical, issueResolutions,
    sourceReviewApproval: { reviewer: String(actor.id), snapshot: resolutionSnapshot(candidate), at: now, method: automatic ? 'deterministic_auto_match' : 'bulk_source_review' },
    savePrevalidation: createPrevalidation(candidate, selectedCard, [], actor.id, now), semanticKey: semanticKey(candidate),
    reviewed: true, reviewedBy: String(actor.id), reviewNote, acceptedWarnings: [], status: 'MATCHED', updatedAt: now,
    ...(automatic && canonical.jobNumberMatchRequired ? { jobNumberMatchReview: { sourceJobNumber: canonical.jobNumber, jobCardNumber: canonical.jobCardNumber, jobCardKey: canonical.jobCardKey, confirmedBy: String(actor.id), confirmedAt: now, method: 'deterministic_auto_match' } } : {}),
  };
  const updated = await entries.updateOne({ _id: row._id, updatedAt: row.updatedAt, status: 'PENDING_REVIEW', attemptId: { $exists: false }, 'saveQueue.status': { $nin: ['QUEUED', 'RUNNING'] } }, {
    $set: changes, $unset: { pendingWarnings: '', groupConfirmation: '', groupReviewHolds: '', lastValidationError: '', lastValidationReasonCode: '', lastValidationAt: '', error: '' },
    $push: { resolutionHistory: { $each: issueResolutions }, events: { at: now, status: 'MATCHED', message: automatic ? 'Reliable source and ERP mapping validated automatically.' : 'Reviewer approved source and live ERP mapping in bulk review.' } },
  });
  if (!updated.modifiedCount) throw Object.assign(new Error('Row changed while being approved. Refresh and try again.'), { reasonCode: 'queue_state_changed' });
  return { status: 'MATCHED' };
}
