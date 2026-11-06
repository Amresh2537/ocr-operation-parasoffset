import { resolveSavedUserRows } from "@/lib/saved-user-display.mjs";
import { ObjectId } from "mongodb";
import { database } from "@/lib/mongodb";
import { findSavedCompletion } from "@/lib/erp-entry";
import { errorResponse } from "@/lib/http";
import { requireErpSession } from "@/lib/erp";
import { schedulePdfRetention } from '@/lib/pdf-retention-background';

export const runtime = "nodejs";

export async function POST(_request, { params }) {
  try {
    const session = await requireErpSession();
    const { id } = await params;
    if (!ObjectId.isValid(id)) throw new Error("Invalid extracted entry.");
    const db = await database();
    const objectId = new ObjectId(id);
    const entry = await db.collection("entries").findOne({ _id: objectId });
    if (!entry?.attemptId || !entry.payload) throw new Error("This entry has no ERP write attempt to verify.");
    const completion = await findSavedCompletion(entry);
    if (!completion) throw new Error(`ERP completion not found yet. Check Daily Log using attempt ${entry.attemptId}; do not resend.`);
    const [namedEntry] = await resolveSavedUserRows([{ ...entry, status: "SAVED", completionId: completion.id }], { db, sessionUser: session.user, readOperation: async () => ({ code: 200, body: { completions: [completion] } }) });
    const now = new Date();
    await db.collection("entries").updateOne({ _id: objectId }, { $set: { completionId: completion.id, status: "SAVED", savedAt: entry.savedAt || now, savedBy: entry.savedBy || String(session.user.userId), savedByDisplayName: namedEntry.savedByDisplayName, savedByNameStatus: namedEntry.savedByNameStatus, verifiedAt: now, verifiedBy: String(session.user.userId), error: null, updatedAt: now }, $push: { events: { at: now, status: "SAVED", message: "ERP completion verified manually." } } });
    await db.collection("production_save_attempts").updateMany({ sourceEntryId: id, attemptId: entry.attemptId }, { $set: { outcome: "SAVED", completionId: completion.id, verifiedAt: now } });
    schedulePdfRetention(db, entry.fileId);
    return Response.json({ message: `ERP completion verified. ID: ${completion.id}` });
  } catch (error) { return errorResponse(error, 400); }
}
