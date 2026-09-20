import { ObjectId } from "mongodb";
import { z } from "zod";
import { database } from "@/lib/mongodb";
import { errorResponse } from "@/lib/http";
import { validatedCanonicalEntry } from "@/lib/erp-entry";
import { semanticKey } from "@/lib/erp-mapping";

export const runtime = "nodejs";

const nullableText = z.string().max(1000).nullable();
const bodySchema = z.object({
  jobNumber: z.number().int().positive().nullable(),
  jobCardNumber: z.number().int().positive(),
  clientName: nullableText,
  jobName: nullableText,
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
});

export async function POST(request, { params }) {
  let db;
  let objectId;
  let entry;
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) throw new Error("Invalid extracted entry.");
    const input = bodySchema.parse(await request.json());
    db = await database();
    objectId = new ObjectId(id);
    entry = await db.collection("entries").findOne({ _id: objectId });
    if (!entry) throw new Error("Extracted entry not found.");
    if (entry.attemptId || ["SAVED", "SENDING", "VERIFICATION_REQUIRED", "REJECTED", "DUPLICATE"].includes(entry.status)) throw new Error("This entry is locked after an ERP write attempt, rejection, or duplicate detection.");
    const { reviewNote, ...editable } = input;
    const candidate = await validatedCanonicalEntry({ ...entry, ...editable });
    const duplicate = await db.collection("entries").findOne({
      _id: { $ne: objectId },
      status: { $nin: ["REJECTED", "SUPERSEDED"] },
      semanticKey: semanticKey(candidate),
    });
    if (duplicate) throw new Error("Possible duplicate production row already exists in the import queue.");
    const now = new Date();
    const updated = await db.collection("entries").updateOne(
      { _id: objectId, attemptId: { $exists: false } },
      { $set: { ...candidate, semanticKey: semanticKey(candidate), reviewed: true, reviewNote, status: "MATCHED", error: null, updatedAt: now }, $unset: { lastValidationError: "", lastValidationAt: "" }, $push: { events: { at: now, status: "MATCHED", message: "Source reviewed and live ERP mapping validated." } } },
    );
    if (!updated.modifiedCount) throw new Error("Entry changed while it was being reviewed. Refresh and try again.");
    return Response.json({ message: "PDF row ERP se match ho gayi. Ab Save to ERP kar sakte hain." });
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
