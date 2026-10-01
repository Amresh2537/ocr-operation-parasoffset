import { ObjectId } from "mongodb";
import { z } from "zod";
import { database } from "@/lib/mongodb";
import { requireErpSession } from "@/lib/erp";
import { assessCanonicalEntry } from "@/lib/erp-entry";
import { semanticKey } from "@/lib/erp-mapping";
import { bulkReviewEligibility, bulkReviewSource } from "@/lib/bulk-review.mjs";
import { createStepTimer } from "@/lib/step-timing.mjs";
import { errorResponse } from "@/lib/http";

export const runtime = "nodejs";
const schema = z.object({ ids: z.array(z.string()).min(1).max(20), reviewNote: z.string().trim().min(8).max(1000) });

export async function POST(request) {
  try {
    const session = await requireErpSession();
    const { ids, reviewNote } = schema.parse(await request.json());
    if (ids.some((id) => !ObjectId.isValid(id)) || new Set(ids).size !== ids.length) throw new Error("Select up to 20 distinct rows.");
    const db = await database();
    const rows = await db.collection("entries").find({ _id: { $in: ids.map((id) => new ObjectId(id)) } }).toArray();
    const byId = new Map(rows.map((row) => [String(row._id), row]));
    const acceptedKeys = new Set();
    const results = [];
    for (const id of ids) {
      const row = byId.get(id);
      const timer = createStepTimer("bulk-review-row", id);
      try {
        const reason = row ? bulkReviewEligibility(row) : "Row not found.";
        if (reason) throw new Error(reason);
        const { canonical, warnings } = await assessCanonicalEntry(bulkReviewSource(row));
        timer.mark("erp-read-and-validate");
        if (warnings.length) throw new Error(warnings.join("; "));
        const key = semanticKey(canonical);
        if (acceptedKeys.has(key) || await db.collection("entries").findOne({ _id: { $ne: row._id }, semanticKey: key, status: { $nin: ["REJECTED", "SUPERSEDED"] } })) throw new Error("Duplicate production row already exists in this batch or queue.");
        const now = new Date();
        const updated = await db.collection("entries").updateOne({ _id: row._id, status: "PENDING_REVIEW", attemptId: { $exists: false } }, {
          $set: { ...canonical, semanticKey: key, reviewed: true, reviewedBy: String(session.user.userId), reviewNote, acceptedWarnings: [], status: "MATCHED", updatedAt: now },
          $push: { events: { at: now, status: "MATCHED", message: "Reviewer approved source and live ERP mapping in bulk review." } },
        });
        if (!updated.modifiedCount) throw new Error("Row changed while being approved. Refresh and try again.");
        acceptedKeys.add(key);
        results.push({ id, status: "MATCHED" });
        timer.mark("duplicate-check-and-match");
      } catch (error) { results.push({ id, status: "SKIPPED", reason: String(error.message || error) }); }
      timer.finish();
    }
    const approved = results.filter((item) => item.status === "MATCHED").length;
    return Response.json({ approved, results, message: `${approved}/${ids.length} selected rows approved for ERP save.` });
  } catch (error) { return errorResponse(error, 400); }
}
