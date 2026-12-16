import { productionEntryProjection } from "@/lib/entry-projections.mjs";
import { recordAlreadySaved, isCompletedWork, completionProjection } from "@/lib/completed-work.mjs";
import { sourceReviewIssue, reviewSourceProblems } from '@/lib/review-flow.mjs';
import { applyProductionPolicy } from '@/lib/production-policy.mjs';
import { rowIssues, stampResolutions, resolutionSnapshot } from '@/lib/review-issues.mjs';
import { userNameForAudit } from '@/lib/saved-user-display.mjs';
import { createPrevalidation } from "@/lib/save-prevalidation.mjs";
import { machineSelectionReview } from "@/lib/machine-review.mjs";
import { sourceWarnings } from "@/lib/source-warnings.mjs";
import { duplicateMessage, findMongoDuplicate } from "@/lib/production-duplicate.mjs";
import { sourceOperationMissing } from "@/lib/source-operation.mjs";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { database } from "@/lib/mongodb";
import { errorResponse } from "@/lib/http";
import { assessCanonicalEntry, verifySelectedCard } from "@/lib/erp-entry";
import { semanticKey } from "@/lib/erp-mapping";
import { requireErpSession } from "@/lib/erp";
import { headerShift } from "@/lib/machine-matcher.mjs";
import { sourceJobNumber } from "@/lib/production-auto-match";
import { rowIdentity } from "@/lib/row-identity.mjs";
import { createStepTimer } from "@/lib/step-timing.mjs";
import { confirmReviewerCorrections } from "@/lib/learned-rules-store";
import { after } from "next/server";

export const runtime = "nodejs";
// Review can perform consecutive fresh ERP reads, each with a bounded retry.
export const maxDuration = 300;

const nullableText = z.string().max(1000).nullable();
const bodySchema = z.object({
  deferSaveWarnings: z.boolean().default(false),
  resolutions: z.array(z.object({ code: z.string().max(2000), remark: z.string().max(1000), confirmed: z.boolean(), action: z.string().max(40).optional(), override: z.boolean().optional() })).max(100).default([]),
  jobNumber: z.number().int().positive().nullable(),
  jobNumberCorrectionConfirmedFor: z.number().int().positive().optional(),
  jobCardNumber: z.number().int().positive(),
  jobCardKey: z.string().max(1000).optional(),
  clientName: nullableText,
  jobName: nullableText,
  jobNameSearch: nullableText,
  reference: nullableText,
  sourceMachineName: nullableText,
  shift: nullableText,
  processType: nullableText,
  colour: nullableText,
  printSpec: nullableText,
  workDate: z.string().max(20).nullable(),
  quantity: z.number().positive(),
  unit: nullableText,
  side: nullableText,
  operator: nullableText,
  selectedOperationId: z.number().int().positive(),
  actualMachineId: z.number().int().positive(),
  remarks: z.string().trim().min(1).max(4000),
  reviewNote: z.string().trim().min(8).max(1000),
  conflictResolutionNote: z.string().trim().max(1000).default(""),
  jobNumberMatchConfirmed: z.boolean().default(false),
  warningAccepted: z.boolean().default(false),
});

export async function POST(request, { params }) {
  let db;
  let objectId;
  let entry;
  let timer;
  try {
    const session = await requireErpSession();
    const { id } = await params;
    timer = createStepTimer("review", id);
    if (!ObjectId.isValid(id)) throw new Error("Invalid extracted entry.");
    const input = bodySchema.parse(await request.json());
    db = await database();
    objectId = new ObjectId(id);
    entry = await db.collection("entries").findOne({ _id: objectId }, { projection: productionEntryProjection });
    if (!entry) throw new Error("Extracted entry not found.");
    if (["QUEUED", "RUNNING"].includes(entry.saveQueue?.status) || entry.attemptId || ["SAVED", "ALREADY_SAVED", "TRIAL_SAVED", "SENDING", "VERIFICATION_REQUIRED", "REJECTED", "CANCELLED", "IGNORED", "SUPERSEDED", "DUPLICATE"].includes(entry.status)) throw new Error("This entry is locked after a save, ERP write attempt, rejection, or duplicate detection.");
    const { deferSaveWarnings, resolutions, reviewNote, warningAccepted, jobNumberMatchConfirmed, conflictResolutionNote, jobNumberCorrectionConfirmedFor, ...editable } = input;
    const visibleJobNumber = sourceJobNumber(entry);
    const correctingJobNumber = Boolean(visibleJobNumber && Number(editable.jobNumber) !== visibleJobNumber);
    if (correctingJobNumber && (!editable.jobNumber || jobNumberCorrectionConfirmedFor !== editable.jobNumber)) throw new Error(`PDF row says Job No. ${visibleJobNumber}. Confirm the correction to ${editable.jobNumber || "a valid Job No."} and explain why in the source verification note.`);
    // Only schema-approved review fields belong in the canonical ERP payload.
    // Spreading the stored entry here also copied workflow fields such as
    // pendingWarnings into $set while the update below was unsetting them.
    const actor = { id: session.user.userId, name: await userNameForAudit(db, session.user) };
    const sourceForIssues = applyProductionPolicy({ ...entry, ...editable, shift: editable.shift || headerShift(entry.rawText), shiftConfirmedByReviewer: true });
    if (!Number(editable.jobNumber) && resolutions.some(value => value.code === 'job_no_missing' && value.action === 'confirm_by_name')) {
      const selected = await verifySelectedCard(sourceForIssues, { fresh: true });
      editable.jobCardKey = selected.cardKey;
      sourceForIssues.jobCardKey = selected.cardKey;
    }
    const initialIssues = rowIssues(sourceForIssues).filter(problem => problem.code === "job_no_missing");
    const preliminary = stampResolutions(initialIssues, resolutions, sourceForIssues, actor);
    const { canonical, warnings: liveWarnings, selectedCard } = await assessCanonicalEntry({ ...editable, issueResolutions: preliminary, fileName: entry.fileName, sourceGroup: entry.sourceGroup, sourceParty: entry.sourceParty || entry.originalSource?.clientName || entry.clientName, originalSource: entry.originalSource, extractedQuantity: entry.extractedQuantity, page: entry.page, sourceRow: entry.sourceRow, rawText: entry.rawText, rawHeaderText: entry.rawHeaderText, shiftConfirmedByReviewer: true, dateNeedsConfirmation: entry.dateNeedsConfirmation, dateSourceText: entry.dateSourceText, createdAt: entry.createdAt, shift: sourceForIssues.shift, sourceOperationMissing: sourceOperationMissing(entry), operationConfirmedByReviewer: true }, { manualMachineCorrection: true, freshOperations: true, confirmJobNumberMatch: jobNumberMatchConfirmed, conflictResolutionNote, measure: timer.measure });
    const { manualMachineCorrection, ...candidate } = canonical;
    if (correctingJobNumber) {
      candidate.localJobNumber = editable.jobNumber;
      candidate.originalSource = { jobNumber: visibleJobNumber, ...entry.originalSource };
    }
    const now = new Date();
    const jobNumberCorrection = correctingJobNumber ? {
      code: 'job_number_corrected', title: `Job No corrected: ${visibleJobNumber} → ${candidate.jobNumber}`,
      remark: reviewNote, confirmed: true, reviewer: String(actor.id), reviewerName: actor.name,
      at: now, snapshot: resolutionSnapshot(candidate),
      confirmedValues: { jobNumber: candidate.jobNumber, previousJobNumber: visibleJobNumber },
    } : null;
    timer.mark("erp-read-and-validate");
    const sameSubmission = findMongoDuplicate(await db.collection("entries").find({
      _id: { $ne: objectId },
      jobCardNumber: candidate.jobCardNumber,
      selectedOperationId: candidate.selectedOperationId,
      quantity: candidate.quantity,
      workDate: candidate.workDate,
      status: { $in: ["MATCHED", "SENDING", "VERIFICATION_REQUIRED", "SAVED"] },
    }, { projection: completionProjection }).toArray(), candidate);
    if (sameSubmission) {
      const already = await recordAlreadySaved(db, entry, candidate, sameSubmission, { jobNumberCorrection });
      if (already) return Response.json(already);
      throw new Error(duplicateMessage(sameSubmission, candidate));
    }
    const duplicate = await db.collection("entries").findOne({
      _id: { $ne: objectId },
      status: { $nin: ["REJECTED", "SUPERSEDED", "TRIAL_SAVED"] },
      semanticKey: semanticKey(candidate),
    }, { projection: { _id: 1 } });
    if (duplicate) throw new Error("Possible duplicate production row already exists in the import queue.");
    const warnings = [...new Set([...liveWarnings, ...sourceWarnings(entry)])];

    if (warnings.length && !warningAccepted && !deferSaveWarnings) {
      await db.collection("entries").updateOne(
        { _id: objectId, updatedAt: entry.updatedAt, "saveQueue.status": { $nin: ["QUEUED", "RUNNING"] }, attemptId: { $exists: false } },
        { $set: { pendingWarnings: warnings, updatedAt: new Date() }, $unset: { groupConfirmation: "", groupReviewHolds: "", lastValidationError: "", lastValidationAt: "", lastValidationReasonCode: "" } },
      );
      timer.mark("warning-confirmation");
      timer.finish();
      return Response.json({
        error: "Please confirm the ERP caution before continuing.",
        requiresConfirmation: true,
        warnings,
      }, { status: 409 });
    }
    const problems = reviewSourceProblems(entry, { ...entry, ...candidate }, { card: selectedCard, warnings });
    const issueResolutions = stampResolutions(deferSaveWarnings ? problems.filter(sourceReviewIssue) : problems, resolutions, candidate, actor, now);
    if (jobNumberCorrection) issueResolutions.push(jobNumberCorrection);
    const updated = await db.collection("entries").updateOne(
      { _id: objectId, updatedAt: entry.updatedAt, "saveQueue.status": { $nin: ["QUEUED", "RUNNING"] }, attemptId: { $exists: false } },
      { $set: { ...candidate, issueResolutions, sourceReviewApproval: deferSaveWarnings ? { reviewer: String(actor.id), snapshot: resolutionSnapshot(candidate), at: now } : null, savePrevalidation: createPrevalidation(candidate, selectedCard, warnings, session.user.userId, now), semanticKey: semanticKey(candidate), reviewed: true, reviewNote, jobIdentityResolution: candidate.jobIdentityConflict ? { conflict: candidate.jobIdentityConflict, note: conflictResolutionNote, resolvedBy: String(session.user.userId), resolvedAt: now } : null, jobNumberMatchReview: candidate.jobNumberMatchRequired ? { sourceJobNumber: candidate.jobNumber, jobCardNumber: candidate.jobCardNumber, jobCardKey: candidate.jobCardKey, confirmedBy: String(session.user.userId), confirmedAt: now } : null, machineSelectionReview: machineSelectionReview(candidate, session.user.userId, reviewNote, now), matchEvidence: { sourceJobNumber: editable.jobNumber, sourceJobName: editable.jobName, selectedJobCardNumber: candidate.jobCardNumber, method: "manual_source_review", reviewedBy: String(session.user.userId), at: now }, acceptedWarnings: deferSaveWarnings ? [] : warnings, warningAcceptedAt: !deferSaveWarnings && warnings.length ? now : null, status: "MATCHED", error: null, updatedAt: now }, $unset: { groupConfirmation: "", groupReviewHolds: "", lastValidationError: "", lastValidationAt: "", lastValidationReasonCode: "", pendingWarnings: "", duplicateBlockedReason: "", duplicateBlockedAt: "" }, $push: { resolutionHistory: { $each: issueResolutions }, events: { at: now, status: "MATCHED", message: warnings.length ? `Source matched after reviewer accepted ${warnings.length} caution(s).` : "Source reviewed and live ERP mapping validated." } } },
    );
    if (!updated.modifiedCount) throw new Error("Entry changed while it was being reviewed. Refresh and try again.");
    timer.mark("duplicate-check-and-match");
    // The approved row is durable. Optional alias learning must not hold the
    // review response open and delay the browser's subsequent save request.
    after(async () => {
      try { await timer.measure("db-rule-learning", () => confirmReviewerCorrections({ entry, candidate, selectedCard, session, rowId: rowIdentity(entry) })); }
      catch { console.error('[production-review] Rule learning failed after approval.'); }
    });
    const timings = timer.finish();
    return Response.json({ message: "The PDF row was matched with ERP and is ready to save.", timings });
  } catch (error) {
    timer?.finish();
    if (db && objectId && entry && !entry.attemptId && entry.status !== "DUPLICATE" && !isCompletedWork(entry)) {
      await db.collection("entries").updateOne(
        { _id: objectId, updatedAt: entry.updatedAt, "saveQueue.status": { $nin: ["QUEUED", "RUNNING"] }, attemptId: { $exists: false } },
        { $set: { lastValidationReasonCode: error.reasonCode || "validation_failed", lastValidationError: String(error.message || error).slice(0, 500), lastValidationAt: new Date(), updatedAt: new Date() } },
      );
    }
    return errorResponse(error, 400);
  }
}
