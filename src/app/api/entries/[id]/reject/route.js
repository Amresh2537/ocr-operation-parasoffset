import { ObjectId } from "mongodb";
import { database } from "@/lib/mongodb";
import { errorResponse } from "@/lib/http";

export const runtime = "nodejs";

export async function POST(_request, { params }) {
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) throw new Error("Invalid extracted entry.");
    const db = await database();
    const now = new Date();
    const result = await db.collection("entries").updateOne(
      { _id: new ObjectId(id), attemptId: { $exists: false }, status: { $nin: ["SAVED", "REJECTED"] } },
      { $set: { status: "REJECTED", rejectionReason: "Rejected by reviewer.", updatedAt: now }, $push: { events: { at: now, status: "REJECTED", message: "Excluded by reviewer." } } },
    );
    if (!result.modifiedCount) throw new Error("Entry cannot be rejected after an ERP write attempt.");
    return Response.json({ message: "Entry review queue se reject kar di gayi." });
  } catch (error) { return errorResponse(error, 400); }
}
