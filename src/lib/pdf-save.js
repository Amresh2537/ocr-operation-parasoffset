import "server-only";
import { randomUUID } from "node:crypto";
import { ObjectId } from "mongodb";
import { database, trialDatabase } from "./mongodb";
import { erpRequest, requireErpSession } from "./erp";
import { validatedCanonicalEntry, findSavedCompletion } from "./erp-entry";
import { completionPayload, semanticKey } from "./erp-mapping";
import { duplicateMessage, findErpDuplicate, productionDuplicateKey } from "./production-duplicate.mjs";
import { invalidatePdfErpMasterCache } from "./pdf-erp-cache";
import { createStepTimer } from "./step-timing.mjs";

export function pdfWriteMode() {
  const mode = String(process.env.PDF_ERP_WRITE_MODE || "live").trim().toLowerCase();
  if (!["live", "trial", "dry-run"].includes(mode)) throw new Error("PDF_ERP_WRITE_MODE must be live, trial, or dry-run.");
  return mode;
}

export async function saveApprovedEntry(id, { batchKeys } = {}) {
  const session = await requireErpSession();
  if (!ObjectId.isValid(id)) throw new Error("Invalid extracted entry.");
  const mode = pdfWriteMode();
  const objectId = new ObjectId(id);
  const timer = createStepTimer("save", id);
  let db;
  let attemptId;
  try {
    db = await database();
    const entry = await db.collection("entries").findOne({ _id: objectId, status: "MATCHED", reviewed: true, attemptId: { $exists: false } });
    if (!entry) throw new Error("Entry must be reviewed and freshly matched before saving.");
    timer.mark("load-entry");
    const canonical = await validatedCanonicalEntry(entry);
    timer.mark("erp-master-validation");
    const submissionKey = productionDuplicateKey(canonical);
    if (!submissionKey) throw new Error("Job Card, operation, date, quantity and machine are required for duplicate protection.");
    if (batchKeys?.has(submissionKey)) throw new Error(`Already entered in this batch on ${canonical.workDate} by this reviewer.`);
    const [existing, legacy, detail] = await Promise.all([
      db.collection("entries").findOne({ _id: { $ne: objectId }, submissionKey }),
      db.collection("entries").findOne({ _id: { $ne: objectId }, jobCardNumber: canonical.jobCardNumber, selectedOperationId: canonical.selectedOperationId, workDate: canonical.workDate, quantity: canonical.quantity, actualMachineId: canonical.actualMachineId, status: { $in: ["SENDING", "VERIFICATION_REQUIRED", "SAVED", "TRIAL_SAVED"] } }),
      erpRequest("GET", `/api/schedule/operations/${canonical.selectedOperationId}`),
    ]);
    if (existing || legacy) throw new Error(duplicateMessage({ workDate: (existing || legacy).workDate, recordedBy: (existing || legacy).savedBy || (existing || legacy).reviewedBy || "unknown user" }));
    if (detail.code !== 200 || !Array.isArray(detail.body?.completions)) throw new Error("ERP duplicate check is unavailable; save was blocked.");
    const erpDuplicate = findErpDuplicate(detail.body.completions, canonical);
    if (erpDuplicate) throw new Error(duplicateMessage(erpDuplicate));
    timer.mark("duplicate-check");
    attemptId = randomUUID();
    const payload = completionPayload(canonical, attemptId);
    if (mode === "dry-run") {
      timer.finish();
      return { mode, payload, message: "Dry-run complete. Intended ERP payload generated; no ERP or trial database write was made." };
    }
    if (mode === "trial") {
      const trialDb = await trialDatabase();
      const now = new Date();
      let trialRecord;
      try {
        trialRecord = await trialDb.collection("trial_completions").insertOne({
          submissionKey, sourceEntryId: id, payload, jobCardNumber: canonical.jobCardNumber,
          workDate: canonical.workDate, savedBy: String(session.user.userId), createdAt: now,
        });
      } catch (error) {
        if (error.code === 11000) throw new Error(`Already entered on ${canonical.workDate} by a trial reviewer.`);
        throw error;
      }
      const updated = await db.collection("entries").updateOne({ _id: objectId, status: "MATCHED", attemptId: { $exists: false } }, {
        $set: { trialCompletionId: String(trialRecord.insertedId), submissionKey, status: "TRIAL_SAVED", savedBy: String(session.user.userId), updatedAt: now },
        $push: { events: { at: now, status: "TRIAL_SAVED", message: "Saved to trial database only; live ERP was not called." } },
      });
      if (!updated.modifiedCount) throw new Error("Trial record was saved, but the source row changed. Inspect the trial ledger before retrying.");
      batchKeys?.add(submissionKey);
      timer.mark("trial-database-save");
      timer.finish();
      return { mode, trialCompletionId: String(trialRecord.insertedId), message: `Saved in trial database. ID: ${trialRecord.insertedId}. No live ERP write.` };
    }
    const now = new Date();
    const claimed = await db.collection("entries").updateOne({ _id: objectId, status: "MATCHED", attemptId: { $exists: false } }, {
      $set: { attemptId, payload, submissionKey, semanticKey: semanticKey(canonical), status: "SENDING", savedBy: String(session.user.userId), updatedAt: now },
      $push: { events: { at: now, status: "SENDING", message: "ERP write intent saved; automatic retry blocked." } },
    });
    if (!claimed.modifiedCount) throw new Error("Another request already claimed this entry.");
    batchKeys?.add(submissionKey);
    timer.mark("write-intent");
    const response = await erpRequest("POST", "/api/schedule/completions", payload);
    if (response.code < 200 || response.code >= 300) {
      const validatorReason = response.body?.message || response.body?.error || response.excerpt || `HTTP ${response.code}`;
      await db.collection("entries").updateOne({ _id: objectId, attemptId }, { $set: { httpCode: response.code, response: response.excerpt, submissionError: { codePath: "src/lib/pdf-save.js:saveApprovedEntry -> erpRequest POST /api/schedule/completions", payload, validatorReason: String(validatorReason).slice(0, 1000) }, updatedAt: new Date() } });
      console.error("[production-completion-validation]", JSON.stringify({ entryId: id, codePath: "pdf-save.saveApprovedEntry", payload, httpCode: response.code, validatorReason }));
      throw new Error(`ERP rejected workDate=${JSON.stringify(payload.workDate)} (HTTP ${response.code}): ${validatorReason}`);
    }
    invalidatePdfErpMasterCache(`/api/schedule/operations?status=all&jobCardNumber=${canonical.jobCardNumber}`);
    timer.mark("erp-post");
    await db.collection("entries").updateOne({ _id: objectId }, { $set: { httpCode: response.code, response: response.excerpt, responseTruncated: response.truncated, status: "VERIFICATION_REQUIRED", updatedAt: new Date() } });
    const current = await db.collection("entries").findOne({ _id: objectId });
    const completion = await findSavedCompletion(current);
    timer.mark("erp-verification-get");
    if (!completion) {
      timer.finish();
      return { mode, status: "VERIFICATION_REQUIRED", message: `ERP HTTP ${response.code}. Entry verification required; duplicate resend is blocked.` };
    }
    await db.collection("entries").updateOne({ _id: objectId }, { $set: { completionId: completion.id, status: "SAVED", updatedAt: new Date() }, $push: { events: { at: new Date(), status: "SAVED", message: "ERP completion and attempt tag verified." } } });
    timer.finish();
    return { mode, status: "SAVED", completionId: completion.id, message: `Saved and verified in ERP. Completion ID: ${completion.id}` };
  } catch (error) {
    if (db && attemptId && mode === "live") await db.collection("entries").updateOne({ _id: objectId, attemptId }, { $set: { status: "VERIFICATION_REQUIRED", error: String(error.message || error).slice(0, 500), updatedAt: new Date() } });
    timer.finish();
    throw error;
  }
}
