import { ObjectId } from "mongodb";
import { database } from "@/lib/mongodb";
import { findSavedCompletion } from "@/lib/erp-entry";
import { errorResponse } from "@/lib/http";
import { requireErpSession } from "@/lib/erp";

export const runtime = "nodejs";

export async function POST(_request, { params }) {
  try {
    await requireErpSession();
    const { id } = await params;
    if (!ObjectId.isValid(id)) throw new Error("Invalid extracted entry.");
    const db = await database();
    const objectId = new ObjectId(id);
    const entry = await db.collection("entries").findOne({ _id: objectId });
    if (!entry?.attemptId || !entry.payload) throw new Error("This entry has no ERP write attempt to verify.");
    const completion = await findSavedCompletion(entry);
    if (!completion) throw new Error(`ERP completion not found yet. Check Daily Log using attempt ${entry.attemptId}; do not resend.`);
    const now = new Date();
    await db.collection("entries").updateOne({ _id: objectId }, { $set: { completionId: completion.id, status: "SAVED", error: null, updatedAt: now }, $push: { events: { at: now, status: "SAVED", message: "ERP completion verified manually." } } });
    return Response.json({ message: `ERP completion verified. ID: ${completion.id}` });
  } catch (error) { return errorResponse(error, 400); }
}
