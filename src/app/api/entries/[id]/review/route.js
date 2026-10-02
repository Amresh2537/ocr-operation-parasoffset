import { ObjectId } from "mongodb";
import { z } from "zod";
import { database } from "@/lib/mongodb";
import { errorResponse } from "@/lib/http";
import { assessCanonicalEntry } from "@/lib/erp-entry";
import { semanticKey } from "@/lib/erp-mapping";
import { requireErpSession } from "@/lib/erp";
import { rankOperationCandidates } from "@/lib/operation-matcher.mjs";
import { learnOperationCorrection, learnMachineCorrection } from "@/lib/workspace-skills";
import { headerShift } from "@/lib/machine-matcher.mjs";
import { jobNumberFromText } from "@/lib/production-auto-match";
import { rowIdentity } from "@/lib/row-identity.mjs";
import { createStepTimer } from "@/lib/step-timing.mjs";

export const runtime = "nodejs";

const nullableText = z.string().max(1000).nullable();
const bodySchema = z.object({
  jobNumber: z.number().int().positive().nullable(),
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
    entry = await db.collection("entries").findOne({ _id: objectId });
    if (!entry) throw new Error("Extracted entry not found.");
    if (entry.attemptId || ["SAVED", "TRIAL_SAVED", "SENDING", "VERIFICATION_REQUIRED", "REJECTED", "DUPLICATE"].includes(entry.status)) throw new Error("This entry is locked after a save, ERP write attempt, rejection, or duplicate detection.");
    const { reviewNote, warningAccepted, ...editable } = input;
    const visibleJobNumber = jobNumberFromText(entry.rawText);
    if (visibleJobNumber && Number(editable.jobNumber) !== visibleJobNumber) throw new Error(`PDF row says Job No. ${visibleJobNumber}, but selected PDF Job No. is ${editable.jobNumber || "missing"}. Correct the row before matching ERP.`);
    // Only schema-approved review fields belong in the canonical ERP payload.
    // Spreading the stored entry here also copied workflow fields such as
    // pendingWarnings into $set while the update below was unsetting them.
    const { canonical, warnings: liveWarnings } = await assessCanonicalEntry({ ...editable, page: entry.page, sourceRow: entry.sourceRow, rawText: entry.rawText, dateNeedsConfirmation: entry.dateNeedsConfirmation, dateSourceText: entry.dateSourceText, createdAt: entry.createdAt, shift: editable.shift || headerShift(entry.rawText), manualMachineCorrection: true });
    const { manualMachineCorrection, ...candidate } = canonical;
    timer.mark("erp-read-and-validate");
    const sameSubmission = await db.collection("entries").findOne({
      _id: { $ne: objectId },
      fileId: { $ne: entry.fileId },
      jobCardNumber: candidate.jobCardNumber,
      selectedOperationId: candidate.selectedOperationId,
      actualMachineId: candidate.actualMachineId,
      workDate: candidate.workDate,
      status: { $in: ["MATCHED", "SENDING", "VERIFICATION_REQUIRED", "SAVED"] },
    });
    if (sameSubmission) throw new Error("This same document has already been submitted for this date, machine, operation and job.");
    const duplicate = await db.collection("entries").findOne({
      _id: { $ne: objectId },
      status: { $nin: ["REJECTED", "SUPERSEDED"] },
      semanticKey: semanticKey(candidate),
    });
    if (duplicate) throw new Error("Possible duplicate production row already exists in the import queue.");
    const otherDate = await db.collection("entries").findOne({
      _id: { $ne: objectId },
      jobCardNumber: candidate.jobCardNumber,
      selectedOperationId: candidate.selectedOperationId,
      actualMachineId: candidate.actualMachineId,
      workDate: { $ne: candidate.workDate },
      status: { $in: ["MATCHED", "SENDING", "VERIFICATION_REQUIRED", "SAVED"] },
    });
    const warnings = [...liveWarnings];
    if (otherDate) warnings.push(`The same job, machine and operation was also entered on ${otherDate.workDate || "another date"}.`);
    if (warnings.length && !warningAccepted) {
      await db.collection("entries").updateOne(
        { _id: objectId, attemptId: { $exists: false } },
        { $set: { pendingWarnings: warnings, updatedAt: new Date() }, $unset: { lastValidationError: "", lastValidationAt: "" } },
      );
      timer.mark("warning-confirmation");
      timer.finish();
      return Response.json({
        error: "Please confirm the ERP caution before continuing.",
        requiresConfirmation: true,
        warnings,
      }, { status: 409 });
    }
    const now = new Date();
    const updated = await db.collection("entries").updateOne(
      { _id: objectId, attemptId: { $exists: false } },
      { $set: { ...candidate, semanticKey: semanticKey(candidate), reviewed: true, reviewNote, acceptedWarnings: warnings, warningAcceptedAt: warnings.length ? now : null, status: "MATCHED", error: null, updatedAt: now }, $unset: { lastValidationError: "", lastValidationAt: "", pendingWarnings: "" }, $push: { events: { at: now, status: "MATCHED", message: warnings.length ? `Source matched after reviewer accepted ${warnings.length} caution(s).` : "Source reviewed and live ERP mapping validated." } } },
    );
    if (!updated.modifiedCount) throw new Error("Entry changed while it was being reviewed. Refresh and try again.");
    timer.mark("duplicate-check-and-match");
    let learningMessage = "";
    if (candidate.processType && candidate.operationName && warningAccepted) {
      const match = rankOperationCandidates([{ operationId: candidate.selectedOperationId, operationName: candidate.operationName }], {
        filename: entry.fileName, processType: candidate.processType,
      });
      if (match.score < 0.9) {
        try {
          const learning = await learnOperationCorrection({ processType: candidate.processType, fileName: entry.fileName, erpName: candidate.operationName, rowId: rowIdentity(entry), session });
          learningMessage = learning.active ? " Operation alias activated after two distinct row confirmations." : " Operation correction recorded (1 of 2 distinct rows); alias is not active yet.";
        } catch {
          learningMessage = " The row was matched, but the operation correction could not be saved for future reviews.";
        }
      }
    }
    if (candidate.sourceMachineName && candidate.actualMachineId && Number(entry.actualMachineId || entry.autoReadiness?.suggestedMachineId) !== Number(candidate.actualMachineId)) {
      try {
        const learning = await learnMachineCorrection({ sourceName: candidate.sourceMachineName, machineId: candidate.actualMachineId, rowId: rowIdentity(entry), session });
        if (learning.active) {
          await db.collection("entries").updateMany({ fileId: entry.fileId, page: entry.page, sourceMachineName: candidate.sourceMachineName, status: "PENDING_REVIEW", attemptId: { $exists: false } }, {
            $unset: { autoReadiness: "" }, $set: { updatedAt: new Date() },
          });
        }
        learningMessage += learning.active ? " Machine alias activated after two distinct row confirmations." : " Machine correction recorded (1 of 2 distinct rows); alias is not active yet.";
      } catch {
        learningMessage += " The row was matched, but the machine correction could not be saved for future reviews.";
      }
    }
    timer.finish();
    return Response.json({ message: `The PDF row was matched with ERP and is ready to save.${learningMessage}` });
  } catch (error) {
    timer?.finish();
    if (db && objectId && entry && !entry.attemptId && entry.status !== "DUPLICATE") {
      await db.collection("entries").updateOne(
        { _id: objectId, attemptId: { $exists: false } },
        { $set: { lastValidationError: String(error.message || error).slice(0, 500), lastValidationAt: new Date(), updatedAt: new Date() } },
      );
    }
    return errorResponse(error, 400);
  }
}
