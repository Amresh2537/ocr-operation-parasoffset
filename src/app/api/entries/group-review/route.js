import { recordAlreadySaved } from "@/lib/completed-work.mjs";
import { groupReviewToken } from '@/lib/erp-groups.mjs';
import { ObjectId } from 'mongodb';
import { z } from 'zod';
import { database } from '@/lib/mongodb';
import { requireErpSession, erpRequest } from '@/lib/erp';
import { assessCanonicalEntry, verifySelectedCard } from '@/lib/erp-entry';
import { semanticKey } from '@/lib/erp-mapping';
import { errorResponse } from '@/lib/http';
import { applyProductionPolicy } from '@/lib/production-policy.mjs';
import { jobNumberFromText } from '@/lib/production-auto-match';
import { bulkReviewSource } from '@/lib/bulk-review.mjs';
import { groupReviewBlock, groupReviewKey, groupReviewSnapshot, groupIssueCodes, groupReviewHolds } from '@/lib/group-review.mjs';
import { jobIdentityConflict } from '@/lib/job-number-review.mjs';
import { cardConflictMessage } from '@/lib/job-card-match.mjs';
import { partyWarning } from '@/lib/production-reference.mjs';
import { rowIssues, stampResolutions } from '@/lib/review-issues.mjs';
import { sourceWarnings } from '@/lib/source-warnings.mjs';
import { machineSelectionReview } from '@/lib/machine-review.mjs';
import { createPrevalidation } from '@/lib/save-prevalidation.mjs';
import { productionDuplicateKey, findMongoDuplicate, findErpDuplicate, duplicateMessage } from '@/lib/production-duplicate.mjs';

export const runtime = 'nodejs';
const schema = z.object({
  rows: z.array(z.object({ id: z.string(), snapshot: z.string() })).min(1).max(100),
  jobCardNumber: z.number().int().positive(), jobCardKey: z.string().min(1),
  selectedOperationId: z.number().int().positive(), actualMachineId: z.number().int().positive(),
  confirmed: z.literal(true), jobNumberMatchConfirmed: z.literal(true),
  clientName: z.string().trim().min(1).max(1000).optional(),
  conflictResolutionNote: z.string().trim().max(1000).optional(),
  confirmByName: z.boolean(), remark: z.string().trim().max(1000).optional(),
});
export async function POST(request) {
  try {
    const session = await requireErpSession();
    const input = schema.parse(await request.json());
    const enteredRemark = input.remark || '';
    const enteredConflictNote = input.conflictResolutionNote || '';
    // Record the explicit checkbox confirmation even when the reviewer leaves
    // optional text blank. These are system audit messages, not invented reasons.
    input.remark = enteredRemark.length >= 8 ? enteredRemark : enteredRemark ? `Reviewer note: ${enteredRemark}` : 'Group mapping explicitly confirmed by reviewer.';
    input.conflictResolutionNote = enteredConflictNote.length >= 8 ? enteredConflictNote : enteredConflictNote ? `Reviewer note: ${enteredConflictNote}` : 'Reviewer explicitly confirmed the PDF/ERP job name and party difference for this group.';
    if (new Set(input.rows.map(row => row.id)).size !== input.rows.length || input.rows.some(row => !ObjectId.isValid(row.id))) throw new Error('Choose distinct valid rows.');
    const db = await database();
    const entries = db.collection('entries');
    const rows = await entries.find({ _id: { $in: input.rows.map(row => new ObjectId(row.id)) } }).toArray();
    if (rows.length !== input.rows.length || new Set(rows.map(groupReviewKey)).size !== 1) throw new Error('Rows must belong to one file, PDF job and suggested JC group.');
    const accepted = new Map();
    const results = [];
    for (const submitted of input.rows) {
      const row = rows.find(row => String(row._id) === submitted.id);
      try {
        if (row.status !== 'PENDING_REVIEW' || row.attemptId || ['QUEUED', 'RUNNING'].includes(row.saveQueue?.status)) throw new Error('Only unlocked pending rows can be group reviewed.');
        if (submitted.snapshot !== groupReviewSnapshot(row) && submitted.snapshot !== groupReviewToken(row)) throw new Error('Row edited since group opened. Refresh and confirm its current values.');
        const block = groupReviewBlock(row);
        if (block) throw new Error(block);
        if (!Number(row.jobNumber) && (!input.confirmByName || !row.jobName?.trim())) throw new Error('Missing PDF Job No: Confirm by name is required.');
        const visibleNumber = jobNumberFromText(row.rawText);
        if (visibleNumber && Number(row.jobNumber) !== visibleNumber) throw new Error(`PDF row says Job No. ${visibleNumber}. Correct this row before group review.`);
        const now = new Date();
        const actor = { id: session.user.userId, name: session.user.name || session.user.username || 'Unknown user (unverified)' };
        const source = applyProductionPolicy({ ...bulkReviewSource({ ...row, autoReadiness: row.autoReadiness || {} }), ...(input.clientName ? { clientName: input.clientName } : {}), jobCardNumber: input.jobCardNumber, jobCardKey: input.jobCardKey, selectedOperationId: input.selectedOperationId, actualMachineId: input.actualMachineId, rawHeaderText: row.rawHeaderText, sourceGroup: row.sourceGroup, sourceParty: row.sourceParty || row.originalSource?.clientName || row.clientName, dateNeedsConfirmation: row.dateNeedsConfirmation, sourceOperationMissing: row.sourceOperationMissing, operationConfirmedByReviewer: true });
        const resolutions = [...groupIssueCodes].map(code => ({ code, confirmed: true, remark: input.remark, action: code === 'job_no_missing' ? 'confirm_by_name' : 'confirm' }));
        if (!Number(source.jobNumber)) {
          const card = await verifySelectedCard(source, { fresh: true });
          source.jobCardKey = card.cardKey;
          source.issueResolutions = stampResolutions(rowIssues(source).filter(problem => problem.code === 'job_no_missing'), resolutions, source, actor, now);
        }
        const { canonical, selectedCard, warnings } = await assessCanonicalEntry(source, { freshOperations: true, manualMachineCorrection: true, confirmJobNumberMatch: true, conflictResolutionNote: input.conflictResolutionNote || '' });
        const candidate = { ...row, ...canonical };
        const conflict = jobIdentityConflict(candidate, selectedCard);
        candidate.jobIdentityConflict = conflict;
        candidate.jobIdentityResolution = conflict && input.conflictResolutionNote ? { conflict, note: input.conflictResolutionNote, resolvedBy: String(actor.id), reviewerName: actor.name, resolvedAt: now, snapshot: groupReviewSnapshot(candidate), noteSource: enteredConflictNote ? 'reviewer' : 'group-confirmation' } : null;
        const resolvedConflict = Boolean(candidate.jobIdentityResolution);
        const identityWarnings = resolvedConflict ? [cardConflictMessage(candidate, selectedCard), partyWarning(candidate.clientName, selectedCard.clientName)].filter(Boolean) : [];
        const rowWarnings = [...new Set([...warnings, ...sourceWarnings(row)])].filter(reason => !identityWarnings.includes(reason));
        const problems = rowIssues(candidate, { card: selectedCard });
        const holds = groupReviewHolds(problems.filter(problem => !(resolvedConflict && problem.code === 'job_identity_conflict')), rowWarnings);
        // Each row reads its exact operation's fresh completions; no ERP writes here.
        const detail = await erpRequest('GET', `/api/schedule/operations/${candidate.selectedOperationId}`);
        if (detail.code !== 200 || !Array.isArray(detail.body?.completions)) throw new Error('ERP completion history could not be verified.');
        if (detail.body.jobCardNumber != null && Number(detail.body.jobCardNumber) !== Number(candidate.jobCardNumber)) throw new Error('Operation detail belongs to a different JC.');
        const pending = Number(detail.body.pendingQty);
        if (detail.body.pendingQty == null || detail.body.pendingQty === '' || !Number.isFinite(pending) || pending < 0) holds.push({ code: 'pending_unverified', reason: 'Fresh ERP pending quantity is unavailable; check this row individually.' });
        else if (Number(candidate.quantity) > pending && !holds.some(hold => hold.code === 'qty_over_pending')) holds.push({ code: 'qty_over_pending', reason: `Qty ${candidate.quantity}, pending ${pending}, excess ${Number(candidate.quantity) - pending}` });
        const erpDuplicate = findErpDuplicate(detail.body.completions, candidate);
        const localDuplicate = findMongoDuplicate(await entries.find({ _id: { $ne: row._id }, jobCardNumber: candidate.jobCardNumber, selectedOperationId: candidate.selectedOperationId, quantity: candidate.quantity, workDate: candidate.workDate, status: { $in: ['MATCHED', 'SENDING', 'VERIFICATION_REQUIRED', 'SAVED', 'ERP_REJECTED'] } }).toArray(), candidate);
        const already = await recordAlreadySaved(db, row, candidate, localDuplicate)
          || await recordAlreadySaved(db, row, candidate, erpDuplicate);
        if (already) { results.push({ id: String(row._id), ...already }); continue; }
        const key = productionDuplicateKey(candidate);
        if (erpDuplicate || localDuplicate) holds.push({ code: 'duplicate', reason: duplicateMessage(erpDuplicate || localDuplicate, candidate) });
        const priorRow = accepted.get(key) || await entries.findOne({ _id: { $ne: row._id }, semanticKey: semanticKey(candidate), status: { $nin: ['REJECTED', 'SUPERSEDED', 'TRIAL_SAVED'] } });
        if (priorRow) holds.push({ code: 'duplicate', reason: `Duplicate production row in this group or import queue. ${duplicateMessage(priorRow, candidate)}` });
        if (resolvedConflict) resolutions.push({ code: 'job_identity_conflict', confirmed: true, remark: input.conflictResolutionNote, action: 'confirm' });
        const issueResolutions = stampResolutions(problems.filter(problem => groupIssueCodes.has(problem.code) || (resolvedConflict && problem.code === 'job_identity_conflict')), resolutions, candidate, actor, now);
        const status = holds.length ? 'PENDING_REVIEW' : 'MATCHED';
        const changes = { ...canonical, jobIdentityConflict: conflict, jobIdentityResolution: candidate.jobIdentityResolution, issueResolutions, sourceReviewApproval: null, groupConfirmation: { reviewer: String(actor.id), at: now, remark: input.remark, enteredRemark, remarkSource: enteredRemark ? 'reviewer' : 'group-confirmation', byName: !Number(source.jobNumber), snapshot: groupReviewSnapshot(candidate) }, groupReviewHolds: holds, reviewed: !holds.length, reviewedBy: String(actor.id), reviewNote: input.remark, machineSelectionReview: machineSelectionReview(candidate, actor.id, input.remark, now), jobNumberMatchReview: { sourceJobNumber: candidate.jobNumber, jobCardNumber: candidate.jobCardNumber, jobCardKey: candidate.jobCardKey, confirmedBy: String(actor.id), confirmedAt: now }, savePrevalidation: createPrevalidation(candidate, selectedCard, rowWarnings, actor.id, now), semanticKey: semanticKey(candidate), acceptedWarnings: [], status, updatedAt: now };
        const updated = await entries.updateOne({ _id: row._id, updatedAt: row.updatedAt, status: 'PENDING_REVIEW', attemptId: { $exists: false }, 'saveQueue.status': { $nin: ['QUEUED', 'RUNNING'] } }, { $set: changes, $unset: { pendingWarnings: '', lastValidationError: '', lastValidationReasonCode: '' }, $push: { resolutionHistory: { $each: issueResolutions }, events: { at: now, status, message: 'Group mapping confirmed; row checks run separately.' } } });
        if (!updated.modifiedCount) throw new Error('Row changed during confirmation. Refresh and review this row again.');
        accepted.set(key, { ...candidate, _id: row._id });
        results.push({ id: submitted.id, status, holds });
      } catch (error) {
        const holds = [{ code: error.reasonCode || 'validation_failed', reason: String(error.message || error) }];
        await entries.updateOne({ _id: row._id, updatedAt: row.updatedAt, status: 'PENDING_REVIEW', attemptId: { $exists: false }, 'saveQueue.status': { $nin: ['QUEUED', 'RUNNING'] } }, { $set: { groupReviewHolds: holds } });
        results.push({ id: submitted.id, status: 'HELD', holds });
      }
    }
    return Response.json({ results, message: `${results.filter(row => row.status === 'MATCHED').length} ready; ${results.filter(row => row.status === 'ALREADY_SAVED').length} already saved; ${results.filter(row => !['MATCHED', 'ALREADY_SAVED'].includes(row.status)).length} need individual checks. No rows saved to ERP.` });
  } catch (error) { return errorResponse(error, 400); }
}
