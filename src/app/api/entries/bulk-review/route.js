import { approveBatchRow } from "@/lib/batch-approval.mjs";
import { processingOutcome, logProcessing, processingSummary } from "@/lib/processing-outcome.mjs";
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
    const results = [];
    for (const id of ids) {
      const row = byId.get(id);
      const timer = createStepTimer("bulk-review-row", id);
      try {
        const reason = row ? bulkReviewEligibility(row) : "Row not found.";
        if (reason) throw new Error(reason);
        const outcome = await approveBatchRow({ db, row, source: bulkReviewSource(row), actor: { id: session.user.userId, name: session.user.name || session.user.username }, reviewNote, assess: assessCanonicalEntry, semanticKey });
        const result = processingOutcome(row, { id, ...outcome }, 'validation');
        results.push(result); logProcessing(result);
      } catch (error) {
        const result = processingOutcome(row, { id, status: "SKIPPED", reason: error.message, reasonCode: error.reasonCode || 'validation_failed', issues: error.issues, warnings: error.warnings, statusCode: error.status }, 'validation');
        results.push(result); logProcessing(result);
      }
      timer.finish();
    }
    const approved = results.filter((item) => item.status === "MATCHED").length;
    return Response.json({ approved, results, summary: processingSummary(results), message: `${approved}/${ids.length} selected rows approved for ERP save.` });
  } catch (error) { return errorResponse(error, 400); }
}
