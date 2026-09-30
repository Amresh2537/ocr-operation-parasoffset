import { randomUUID } from "node:crypto";
import { ObjectId } from "mongodb";
import { database } from "@/lib/mongodb";
import { erpRequest, requireErpSession } from "@/lib/erp";
import { validatedCanonicalEntry, findSavedCompletion } from "@/lib/erp-entry";
import { completionPayload, semanticKey } from "@/lib/erp-mapping";
import { errorResponse } from "@/lib/http";

export const runtime = "nodejs";

export async function POST(_request, { params }) {
  let db;
  let objectId;
  let attemptId;
  try {
    await requireErpSession();
    const { id } = await params;
    if (!ObjectId.isValid(id)) throw new Error("Invalid extracted entry.");
    objectId = new ObjectId(id);
    db = await database();
    const entry = await db.collection("entries").findOne({ _id: objectId, status: "MATCHED", reviewed: true, attemptId: { $exists: false } });
    if (!entry) throw new Error("Entry must be reviewed and freshly matched before saving.");
    const canonical = await validatedCanonicalEntry(entry);
    const sameSubmission = await db.collection("entries").findOne({
      _id: { $ne: objectId },
      fileId: { $ne: entry.fileId },
      jobCardNumber: canonical.jobCardNumber,
      selectedOperationId: canonical.selectedOperationId,
      actualMachineId: canonical.actualMachineId,
      workDate: canonical.workDate,
      status: { $in: ["SENDING", "VERIFICATION_REQUIRED", "SAVED"] },
    });
    if (sameSubmission) throw new Error("Duplicate blocked: this same document has already been submitted for this date, machine, operation and job.");
    const duplicate = await db.collection("entries").findOne({ _id: { $ne: objectId }, status: { $in: ["SENDING", "VERIFICATION_REQUIRED", "SAVED"] }, semanticKey: semanticKey(canonical) });
    if (duplicate) throw new Error("Duplicate blocked: this production row already has an ERP write attempt.");
    attemptId = randomUUID();
    const payload = completionPayload(canonical, attemptId);
    const now = new Date();
    const claimed = await db.collection("entries").updateOne(
      { _id: objectId, status: "MATCHED", attemptId: { $exists: false } },
      { $set: { attemptId, payload, status: "SENDING", updatedAt: now }, $push: { events: { at: now, status: "SENDING", message: "ERP write intent saved; automatic retry blocked." } } },
    );
    if (!claimed.modifiedCount) throw new Error("Another request already claimed this entry.");
    const response = await erpRequest("POST", "/api/schedule/completions", payload);
    await db.collection("entries").updateOne({ _id: objectId }, { $set: { httpCode: response.code, response: response.excerpt, responseTruncated: response.truncated, status: "VERIFICATION_REQUIRED", updatedAt: new Date() } });
    const current = await db.collection("entries").findOne({ _id: objectId });
    const completion = await findSavedCompletion(current);
    if (!completion) return Response.json({ message: `ERP HTTP ${response.code}. Entry verification required; duplicate resend is blocked.` });
    await db.collection("entries").updateOne({ _id: objectId }, { $set: { completionId: completion.id, status: "SAVED", updatedAt: new Date() }, $push: { events: { at: new Date(), status: "SAVED", message: "ERP completion and attempt tag verified." } } });
    return Response.json({ message: `Saved and verified in ERP. Completion ID: ${completion.id}` });
  } catch (error) {
    if (db && objectId && attemptId) await db.collection("entries").updateOne({ _id: objectId }, { $set: { status: "VERIFICATION_REQUIRED", error: String(error.message || error).slice(0, 500), updatedAt: new Date() } });
    return errorResponse(error, 400);
  }
}
