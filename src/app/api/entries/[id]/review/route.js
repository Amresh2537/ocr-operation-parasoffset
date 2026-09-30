import { ObjectId } from "mongodb";
import { z } from "zod";
import { database } from "@/lib/mongodb";
import { errorResponse } from "@/lib/http";
import { assessCanonicalEntry } from "@/lib/erp-entry";
import { semanticKey } from "@/lib/erp-mapping";
import { requireErpSession } from "@/lib/erp";

export const runtime = "nodejs";

const nullableText = z.string().max(1000).nullable();
const bodySchema = z.object({
  jobNumber: z.number().int().positive().nullable(),
  jobCardNumber: z.number().int().positive(),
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
  try {
    await requireErpSession();
    const { id } = await params;
    if (!ObjectId.isValid(id)) throw new Error("Invalid extracted entry.");
    const input = bodySchema.parse(await request.json());
    db = await database();
    objectId = new ObjectId(id);
    entry = await db.collection("entries").findOne({ _id: objectId });
    if (!entry) throw new Error("Extracted entry not found.");
    if (entry.attemptId || ["SAVED", "SENDING", "VERIFICATION_REQUIRED", "REJECTED", "DUPLICATE"].includes(entry.status)) throw new Error("This entry is locked after an ERP write attempt, rejection, or duplicate detection.");
    const { reviewNote, warningAccepted, ...editable } = input;
    // Only schema-approved review fields belong in the canonical ERP payload.
    // Spreading the stored entry here also copied workflow fields such as
    // pendingWarnings into $set while the update below was unsetting them.
    const { canonical: candidate, warnings: liveWarnings } = await assessCanonicalEntry(editable);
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
    return Response.json({ message: "The PDF row was matched with ERP and is ready to save." });
  } catch (error) {
    if (db && objectId && entry && !entry.attemptId && entry.status !== "DUPLICATE") {
      await db.collection("entries").updateOne(
        { _id: objectId, attemptId: { $exists: false } },
        { $set: { lastValidationError: String(error.message || error).slice(0, 500), lastValidationAt: new Date(), updatedAt: new Date() } },
      );
    }
    return errorResponse(error, 400);
  }
}
