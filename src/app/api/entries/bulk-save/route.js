import { ObjectId } from "mongodb";
import { z } from "zod";
import { database } from "@/lib/mongodb";
import { requireErpSession } from "@/lib/erp";
import { saveApprovedEntry, pdfWriteMode } from "@/lib/pdf-save";
import { productionDuplicateKey } from "@/lib/production-duplicate.mjs";
import { errorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const maxDuration = 300;
const schema = z.object({ ids: z.array(z.string()).min(1).max(20) });

export async function POST(request) {
  try {
    await requireErpSession();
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
      if (!entry || entry.status !== "MATCHED" || !entry.reviewed) { results.push({ id, status: "SKIPPED", reason: "Row is not approved for saving." }); continue; }
      const key = productionDuplicateKey(entry);
      if (!key) { results.push({ id, status: "SKIPPED", reason: "Duplicate key fields are incomplete." }); continue; }
      if (keys.has(key)) { results.push({ id, status: "SKIPPED", reason: `Already entered in this batch on ${entry.workDate} by this reviewer.` }); continue; }
      keys.add(key);
      queued.push(id);
    }
    for (let index = 0; index < queued.length; index += 3) {
      const batch = queued.slice(index, index + 3);
      const completed = await Promise.all(batch.map(async (id) => {
        try {
          const saved = await saveApprovedEntry(id);
          return { id, status: saved.status || (saved.mode === "trial" ? "TRIAL_SAVED" : "DRY_RUN"), ...saved };
        } catch (error) { return { id, status: "SKIPPED", reason: String(error.message || error) }; }
      }));
      results.push(...completed);
    }
    const mode = pdfWriteMode();
    const saved = results.filter((result) => ["SAVED", "TRIAL_SAVED"].includes(result.status)).length;
    return Response.json({ mode, saved, results, message: `${saved}/${ids.length} approved rows saved in ${mode === "live" ? "ERP" : mode === "trial" ? "trial database" : "dry-run"}. ${results.filter((item) => item.status === "SKIPPED").length} skipped.` });
  } catch (error) { return errorResponse(error, 400); }
}
