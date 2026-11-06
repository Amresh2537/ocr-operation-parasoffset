import { productionEntryProjection } from "./entry-projections.mjs";
import { recordAlreadySaved, completionProjection } from "./completed-work.mjs";
import { rowIssues, unresolvedIssues, stampResolutions } from './review-issues.mjs';
import "server-only";
import { userNameForAudit } from "./saved-user-display.mjs";
import { acquireSaveLock, releaseSaveLock, operationLockKey } from "./save-lock.mjs";
import { pendingQuantityBlock } from "./quantity-guard.mjs";
import { liveModeEnabled, LIVE_MODE_OFF } from "./write-mode.mjs";
import { warningsForSave } from "./save-warnings.mjs";
import { saveBlock, saveError, saveFailure } from "./save-eligibility.mjs";
import { randomUUID } from "node:crypto";
import { ObjectId } from "mongodb";
import { database } from "./mongodb";
import { erpRequest, requireErpSession } from "./erp";
import { assessCanonicalEntry, findSavedCompletion } from "./erp-entry";
import { completionPayload, semanticKey } from "./erp-mapping";
import { duplicateMessage, findMongoDuplicate, findErpDuplicate, productionDuplicateKey } from "./production-duplicate.mjs";
import { invalidatePdfErpMasterCache } from "./pdf-erp-cache";
import { createStepTimer, saveStageTimings } from "./step-timing.mjs";
import { productionSubmissionFailure } from "./production-submit-error.mjs";
import { quantityUnitWarning } from "./quantity-unit.mjs";
import { schedulePdfRetention } from './pdf-retention-background';

export function pdfWriteMode() {
  return String(process.env.PDF_ERP_WRITE_MODE || "").trim().toLowerCase();
}

export async function saveApprovedEntry(id, { batchKeys, warningConfirmationToken, overQuantityOverride = false, resolutionRemark, resolutionInputs = [], directSave = false, queueJobId, authenticatedSession } = {}) {
  if (!liveModeEnabled(pdfWriteMode())) throw saveError("live_mode_off", LIVE_MODE_OFF);
  const timer = createStepTimer("save", id);
  const session = authenticatedSession || await requireErpSession();
  timer.mark("api-auth");
  if (!ObjectId.isValid(id)) throw new Error("Invalid extracted entry.");
  const mode = pdfWriteMode();
  const objectId = new ObjectId(id);
  let db;
  let attemptId;
  let claimed = false;
  const requestId = randomUUID();
  let outcome = "BLOCKED";
  let reasonCode;
  let result;
  let overQuantity;
  let operationLock;
  let sourceFileId;
  try {
    db = await database();
    const actorNameRead = timer.measure('db-actor-name',()=>userNameForAudit(db, session.user));
    const [actorDisplayName, , entry] = await Promise.all([
      actorNameRead,
      actorNameRead.then(name=>timer.measure("db-audit-start", () => db.collection("production_save_attempts").insertOne({ _id: requestId, sourceEntryId: id, mode, actor: String(session.user.userId), actorDisplayName:name, outcome: "REQUESTED", writeAttempted: false, timings: { validationMs: 0, duplicateLookupMs: 0, writeMs: 0, readbackMs: 0, totalMs: 0, measurementStatus: "unverified: attempt in progress" }, createdAt: new Date() }))),
      timer.measure("db-load-entry", () => db.collection("entries").findOne({ _id: objectId }, { projection: productionEntryProjection })),
    ]);
    sourceFileId = entry?.fileId;
    if (queueJobId && entry?.saveQueue?.jobId !== queueJobId) throw saveError('queue_state_changed', 'Queue ownership changed; save was blocked.');
    const blocked = saveBlock(entry, { queueJobId });
    if (blocked) throw saveError(blocked.reasonCode, blocked.reason);
    // Shared mapping approval never grants a fresh quantity or caution override.
    if (entry.groupConfirmation) directSave = false;
    operationLock = await acquireSaveLock(db, operationLockKey(entry));
    if (!operationLock) throw saveError('operation_busy', 'Another row for this JC and operation is saving. Try again after its readback.');
    timer.mark("load-entry");
    // Only reads overlap. Claim, durable intent, ERP POST and verified readback stay ordered.
    const detailRead = timer.measure("erp-duplicate-detail", () => erpRequest("GET", `/api/schedule/operations/${entry.selectedOperationId}`));
    const [assessment, [existingRows, detail]] = await Promise.all([
      timer.measure("erp-canonical-validation", () => assessCanonicalEntry(entry, { freshOperations: true, operationDetail: detailRead, measure: timer.measure })),
      Promise.all([
        timer.measure("db-date-duplicate", () => db.collection("entries").find({ _id: { $ne: objectId }, jobCardNumber: entry.jobCardNumber, selectedOperationId: entry.selectedOperationId, quantity: entry.quantity, workDate: entry.workDate, status: { $in: ["SENDING", "VERIFICATION_REQUIRED", "SAVED", "ERP_REJECTED"] } }, { projection: completionProjection }).toArray()),
        detailRead,
      ]),
    ]);
    const canonical = assessment.canonical;
    if (detail.code !== 200 || detail.body?.pendingQty == null || detail.body.pendingQty === '' || !Number.isFinite(Number(detail.body.pendingQty)) || Number(detail.body.pendingQty) < 0) throw saveError('pending_unverified', 'Fresh ERP pending quantity could not be verified. Save is blocked.');
    const submissionKey = productionDuplicateKey(canonical);
    if (!submissionKey) throw saveError("incomplete_duplicate_key", "Job Card, operation and quantity are required for duplicate protection.");
    if (batchKeys?.has(submissionKey)) throw new Error(`Already entered in this batch on ${canonical.workDate} by this reviewer.`);
    const existing = findMongoDuplicate(existingRows, canonical);
    if (existing) {
      const already = await recordAlreadySaved(db, entry, canonical, existing);
      if (already) { outcome = "ALREADY_SAVED"; return result = { mode, ...already }; }
      throw saveError("duplicate_same_operation_qty", duplicateMessage(existing, canonical));
    }
    if (detail.code !== 200 || !Array.isArray(detail.body?.completions)) throw saveError("duplicate_check_unavailable", "ERP duplicate check is unavailable; save was blocked.");
    const erpDuplicate = findErpDuplicate(detail.body.completions, canonical);
    if (erpDuplicate) {
      const already = await recordAlreadySaved(db, entry, canonical, erpDuplicate);
      if (already) { outcome = "ALREADY_SAVED"; return result = { mode, ...already }; }
      throw saveError(erpDuplicate.duplicateShiftUnverified || erpDuplicate.duplicateDateUnverified ? "duplicate_shift_unverified" : "duplicate_same_operation_qty", duplicateMessage(erpDuplicate, canonical));
    }
    const excess = pendingQuantityBlock(canonical.quantity, detail.body.pendingQty);
    const unitWarning = quantityUnitWarning(canonical, { ...detail.body, operationId: canonical.selectedOperationId });
    // A generic save click cannot acknowledge different quantity units. Use the
    // existing warning challenge, bound to the fresh ERP unit and entered qty.
    if (excess || unitWarning) directSave = false;
    if (unitWarning && !assessment.warnings.includes(unitWarning)) assessment.warnings.push(unitWarning);
    overQuantity = { override: false, completedQty: canonical.quantity, pendingQty: detail.body?.pendingQty ?? 'unverified', erpCompletedQty: detail.body?.workedQty ?? 'unverified', excessQty: excess?.excessQty || 0 };
    assessment.overQuantity = excess ? { ...excess, erpCompletedQty: overQuantity.erpCompletedQty } : null;
    if (excess && !assessment.warnings.includes(excess.reason)) assessment.warnings.push(excess.reason);
    const caution = warningsForSave(entry, assessment, String(session.user.userId));
    if (directSave) {
      resolutionRemark = entry.reviewNote || "Direct Save to ERP requested by reviewer.";
    }
    if (!directSave && warningConfirmationToken && warningConfirmationToken !== caution.token && !caution.fresh.length) throw saveError("stale_save_confirmation", "ERP state changed; review the fresh quantity before saving again.");
    if (caution.fresh.length && !directSave) {
      if (warningConfirmationToken !== caution.token || entry.pendingSaveWarningToken !== caution.token
        || (excess && (overQuantityOverride !== true || !entry.pendingSaveWarningIssuedAt || Date.now() - new Date(entry.pendingSaveWarningIssuedAt).getTime() >= 5 * 60 * 1000))) {
        // Do not change updatedAt: the token is bound to this review snapshot.
        await db.collection("entries").updateOne({ _id: objectId, status: "MATCHED", attemptId: { $exists: false } }, { $set: { pendingSaveWarnings: caution.fresh, pendingSaveWarningToken: caution.token, pendingSaveWarningIssuedAt: new Date(), overQuantity } });
        throw Object.assign(saveError("save_warning_confirmation_required", "New save-time warnings require reviewer confirmation."), { status: 409, requiresConfirmation: true, warnings: caution.fresh, warningConfirmationToken: caution.token, overQuantity: excess ? overQuantity : null });
      }
    }
    if (excess && overQuantityOverride !== true) throw saveError('over_quantity_confirmation_required', 'Explicit confirmation of the excess quantity is required.');
    overQuantity.override = Boolean(excess && overQuantityOverride === true);
    timer.mark("erp-master-validation");
    const saveProblems = rowIssues({ ...entry, ...canonical }, { card: assessment.selectedCard, pendingQty: detail.body?.pendingQty, warnings: caution.warnings });
    let saveResolutions = [];
    const outstanding = unresolvedIssues({ ...entry, ...canonical }, saveProblems);
    if (outstanding.length) {
      // Quantity and new cautions require the fresh server challenge. Notes are optional.
      const canConfirm = outstanding.every(problem => problem.code === 'qty_over_pending' || problem.code.startsWith('erp_warning_'));
      if (!canConfirm || (!directSave && (warningConfirmationToken !== caution.token || entry.pendingSaveWarningToken !== caution.token || !entry.pendingSaveWarningIssuedAt || Date.now() - new Date(entry.pendingSaveWarningIssuedAt).getTime() >= 5 * 60 * 1000))) {
        await db.collection('entries').updateOne({ _id: objectId, status: 'MATCHED', attemptId: { $exists: false } }, { $set: { pendingSaveWarningToken: caution.token, pendingSaveWarningIssuedAt: new Date(), pendingSaveWarnings: outstanding.map(p => p.reason) } });
        throw Object.assign(saveError(outstanding[0].code, outstanding[0].reason), { issues: outstanding, requiresConfirmation: canConfirm, warnings: outstanding.map(p => p.reason), warningConfirmationToken: caution.token, overQuantity: excess ? overQuantity : null });
      }
      saveResolutions = stampResolutions(outstanding, outstanding.map(problem => resolutionInputs.find(value => value.code === problem.code) || ({ code: problem.code, confirmed: true, override: overQuantityOverride, remark: resolutionRemark })), canonical, { id: session.user.userId, name: actorDisplayName });
    }
    timer.mark("duplicate-check");
    attemptId = randomUUID();
    const payload = completionPayload(canonical, attemptId);
    const now = new Date();
    const claimResult = await db.collection("entries").updateOne({ _id: objectId, status: "MATCHED", updatedAt: entry.updatedAt, attemptId: { $exists: false } }, {
      $set: { issueResolutions: [...(entry.issueResolutions || []), ...saveResolutions], attemptId, payload, submissionKey, semanticKey: semanticKey(canonical), status: "SENDING", saveMode: "live", savedBy: String(session.user.userId), savedByDisplayName: actorDisplayName, savedByNameStatus: actorDisplayName ? "resolved" : "unverified", overQuantity, acceptedSaveWarnings: caution.warnings, saveWarningConfirmedAt: caution.fresh.length ? now : null, saveWarningConfirmedBy: caution.fresh.length ? String(session.user.userId) : null, saveWarningConfirmationMode: directSave ? "direct_save_click" : "warning_challenge", updatedAt: now },
      $unset: { pendingSaveWarnings: "", pendingSaveWarningToken: "", pendingSaveWarningIssuedAt: "" },
      $push: { resolutionHistory: { $each: saveResolutions }, events: { at: now, status: "SENDING", message: "ERP write intent saved; automatic retry blocked." } },
    });
    if (!claimResult.modifiedCount) throw saveError("concurrent_save", "Another request already claimed this entry.");
    claimed = true;
    await db.collection("production_save_attempts").updateOne({ _id: requestId }, { $set: { attemptId, payload, submissionKey, outcome: "SENDING", writeAttempted: true, attemptedAt: new Date() } });
    batchKeys?.add(submissionKey);
    timer.mark("write-intent");
    let response;
    try { response = await timer.measure("erp-completion-write", () => erpRequest("POST", "/api/schedule/completions", payload)); }
    finally { timer.mark("erp-write"); }
    const recordResponse = () => db.collection("production_save_attempts").updateOne({ _id: requestId }, { $set: { httpCode: response.code, response: response.excerpt, responseTruncated: response.truncated } });
    if (response.code < 200 || response.code >= 300) {
      await recordResponse();
      const failure = productionSubmissionFailure(payload, response);
      await db.collection("entries").updateOne({ _id: objectId, attemptId }, { $set: { httpCode: response.code, response: response.excerpt, submissionError: failure.record, updatedAt: new Date() } });
      console.error("[production-completion-validation]", JSON.stringify({ entryId: id, ...failure.record, httpCode: response.code }));
      outcome = response.code >= 400 && response.code < 500 && ![408, 499].includes(response.code) ? "ERP_REJECTED" : "VERIFICATION_REQUIRED";
      reasonCode = outcome === "ERP_REJECTED" ? failure.reasonCode : "needs_verification";
      throw saveError(reasonCode, failure.message);
    }
    invalidatePdfErpMasterCache(`/api/schedule/operations?status=all&jobCardNumber=${canonical.jobCardNumber}`);
    const current = { ...entry, payload, attemptId };
    let completion;
    try {
      [,, completion] = await Promise.all([
        recordResponse(),
        db.collection("entries").updateOne({ _id: objectId, attemptId }, { $set: { httpCode: response.code, response: response.excerpt, responseTruncated: response.truncated, status: "VERIFICATION_REQUIRED", updatedAt: new Date() } }),
        timer.measure("erp-readback", () => findSavedCompletion(current)),
      ]);
    } finally { timer.mark("erp-readback"); }
    if (!completion) {
      outcome = "VERIFICATION_REQUIRED";
      return result = { mode, status: "VERIFICATION_REQUIRED", reasonCode: "needs_verification", message: `ERP HTTP ${response.code}. Entry verification required; duplicate resend is blocked.` };
    }
    await timer.measure("db-verified-save", () => db.collection("entries").updateOne({ _id: objectId, attemptId }, { $set: { completionId: completion.id, status: "SAVED", savedAt: new Date(), savedBy: String(session.user.userId), savedByDisplayName: actorDisplayName, savedByNameStatus: actorDisplayName ? "resolved" : "unverified", updatedAt: new Date() }, $push: { events: { at: new Date(), status: "SAVED", message: "ERP completion and attempt tag verified." } } }));
    outcome = "SAVED";
    timer.mark("database-final-status");
    return result = { mode, status: "SAVED", completionId: completion.id, message: `Saved and verified in ERP. Completion ID: ${completion.id}` };
  } catch (error) {
    const failure = saveFailure(error);
    reasonCode ||= failure.reasonCode;
    if (!claimed && db && reasonCode === "quantity_exceeds_pending") await db.collection("entries").updateOne({ _id: objectId, status: "MATCHED", attemptId: { $exists: false } }, { $set: { lastValidationError: failure.reason, lastValidationReasonCode: reasonCode, lastValidationAt: new Date(), updatedAt: new Date() } });
    if (!claimed && db && reasonCode === "duplicate_same_operation_qty") await db.collection("entries").updateOne({ _id: objectId, attemptId: { $exists: false } }, { $set: { duplicateBlockedReason: failure.reason.slice(0, 500), duplicateBlockedAt: new Date() } });
    if (claimed && mode === "live") {
      if (outcome !== "ERP_REJECTED") outcome = "VERIFICATION_REQUIRED";
      if (outcome === "VERIFICATION_REQUIRED") reasonCode = "needs_verification";
      await db.collection("entries").updateOne({ _id: objectId, attemptId }, { $set: { status: outcome, error: failure.reason.slice(0, 500), updatedAt: new Date() } });
      timer.mark("database-error-status");
      return result = { mode, status: outcome, ...failure, reasonCode: outcome === "VERIFICATION_REQUIRED" ? "needs_verification" : reasonCode, message: outcome === "VERIFICATION_REQUIRED" ? "Needs Verify: ERP write result is uncertain. Do not resend." : failure.reason };
    }
    throw Object.assign(error, { reasonCode });
  } finally {
    await releaseSaveLock(db, operationLock);
    const attemptTimings = saveStageTimings(timer.finish());
    if (db) await db.collection("production_save_attempts").updateOne({ _id: requestId }, { $set: { timings: attemptTimings, outcome, reasonCode: reasonCode || (outcome === "VERIFICATION_REQUIRED" ? "needs_verification" : null), finishedAt: new Date(), ...(overQuantity ? { overQuantity } : {}), ...(result?.completionId ? { completionId: result.completionId } : {}) } });
    timer.mark("database-audit-finalize");
    const timings = timer.finish();
    if (result) result.timings = timings;
    if (db && sourceFileId && ['SAVED', 'ALREADY_SAVED'].includes(outcome)) schedulePdfRetention(db, sourceFileId);
  }
}

export async function recordSkippedSave(db, id, failure) {
  await db.collection("production_save_attempts").insertOne({
    _id: randomUUID(), sourceEntryId: id, mode: pdfWriteMode(), outcome: "SKIPPED", writeAttempted: false,
    timings: { validationMs: 0, duplicateLookupMs: 0, writeMs: 0, readbackMs: 0, totalMs: 0, scope: "Skipped before save execution." }, ...failure, createdAt: new Date(), finishedAt: new Date(),
  });
}
