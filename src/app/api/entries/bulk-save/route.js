import { processingOutcome, processingSummary, logProcessing } from "@/lib/processing-outcome.mjs";
import { runOperationSavePool } from "@/lib/operation-save-pool.mjs";
import { liveModeEnabled, LIVE_MODE_OFF } from "@/lib/write-mode.mjs";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { database } from "@/lib/mongodb";
import { requireErpSession } from "@/lib/erp";
import { saveApprovedEntry, pdfWriteMode, recordSkippedSave } from "@/lib/pdf-save";
import { productionDuplicateKey } from "@/lib/production-duplicate.mjs";
import { saveBlock, saveFailure } from "@/lib/save-eligibility.mjs";
import { errorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const maxDuration = 300;
const schema = z.object({ ids: z.array(z.string()).min(1).max(20) });

export async function POST(request) {
  try {
    if (!liveModeEnabled(pdfWriteMode())) throw new Error(LIVE_MODE_OFF);
    const session = await requireErpSession();
    const { ids } = schema.parse(await request.json());
    if (ids.some((id) => !ObjectId.isValid(id)) || new Set(ids).size !== ids.length) throw new Error("Select up to 20 distinct approved rows.");
    const db = await database();
    const rows = await db.collection("entries").find({ _id: { $in: ids.map((id) => new ObjectId(id)) } }).toArray();
    const byId = new Map(rows.map((row) => [String(row._id), row]));
    const keys = new Set();
    const queued = [];
    const results = [];
    for (const id of ids) {
      const entry = byId.get(id);
      const blocked = saveBlock(entry);
      if (blocked) { results.push({ id, status: "SKIPPED", ...blocked }); continue; }
      const key = productionDuplicateKey(entry);
      if (!key) { results.push({ id, status: "SKIPPED", reasonCode: "incomplete_duplicate_key", reason: "Duplicate key fields are incomplete." }); continue; }
      if (keys.has(key)) { results.push({ id, status: "SKIPPED", reasonCode: "duplicate_same_operation_qty", reason: `Already entered in this batch on ${entry.workDate} by this reviewer.` }); continue; }
      keys.add(key);
      queued.push(id);
    }
    results.push(...await runOperationSavePool(queued.map(id => ({ ...byId.get(id), id })), async ({ id }) => {
      try {
        const saved = await saveApprovedEntry(id, { authenticatedSession: session });
        return { id, status: saved.status || "VERIFICATION_REQUIRED", ...saved };
      } catch (error) { return { id, status: error.requiresConfirmation ? "CONFIRMATION_REQUIRED" : "SKIPPED", ...saveFailure(error) }; }
    }));
    for (const skipped of results.filter(result => result.status === "SKIPPED" && !queued.includes(result.id))) {
      await recordSkippedSave(db, skipped.id, { reasonCode: skipped.reasonCode, reason: skipped.reason });
    }
    const outcomes = results.map(result => processingOutcome(byId.get(result.id), result, queued.includes(result.id) ? 'save' : 'validation'));
    outcomes.forEach(logProcessing);
    const mode = pdfWriteMode();
    const saved = results.filter((result) => result.status === "SAVED").length;
    return Response.json({ mode, saved, results: outcomes, summary: processingSummary(outcomes), message: `${saved}/${ids.length} approved rows saved in ERP. ${results.filter((item) => item.status === "SKIPPED").length} skipped.` });
  } catch (error) { return errorResponse(error, 400); }
}
