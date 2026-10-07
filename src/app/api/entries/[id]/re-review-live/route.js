import { ObjectId } from "mongodb";
import { database } from "@/lib/mongodb";
import { requireErpSession } from "@/lib/erp";
import { errorResponse } from "@/lib/http";
import { trialReReviewUpdate } from "@/lib/trial-re-review.mjs";

export const runtime = "nodejs";

export async function POST(_request, { params }) {
  try {
    const session = await requireErpSession();
    const { id } = await params;
    if (!ObjectId.isValid(id)) throw new Error("Invalid extracted entry.");
    const db = await database();
    const objectId = new ObjectId(id);
    const entry = await db.collection("entries").findOne({ _id: objectId });
    const update = trialReReviewUpdate(entry, String(session.user.userId));
    const result = await db.collection("entries").updateOne({
      _id: objectId, status: "TRIAL_SAVED", updatedAt: entry.updatedAt,
      attemptId: { $exists: false }, completionId: { $exists: false },
    }, update);
    if (!result.modifiedCount) throw new Error("Row changed. Refresh before re-reviewing.");
    return Response.json({ message: "Row reopened for individual live review. Historical trial record preserved; fresh approval required. No ERP write made." });
  } catch (error) { return errorResponse(error, 400); }
}
