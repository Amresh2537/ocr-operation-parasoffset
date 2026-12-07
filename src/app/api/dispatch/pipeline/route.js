import { dispatchPostingStatus } from '@/lib/dispatch-posting-status.mjs';
import { dispatchProgressFrom } from '@/lib/dispatch-progress.mjs';
import { database } from "@/lib/mongodb";
import { canAccessDispatch } from "@/lib/mode";
import { errorResponse } from "@/lib/http";
import { dispatchSequenceGaps } from "@/lib/dispatch-pipeline.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    if (!(await canAccessDispatch())) return Response.json({ error: "Dispatch access required." }, { status: 403 });
    const params = new URL(request.url).searchParams;
    const date = params.get("date") || new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) return Response.json({ error: "Enter a valid date." }, { status: 400 });
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15000)]);
    const readOptions = { maxTimeMS: 8000, signal };
    const db = await database({ ensureIndexes: false, interactive: true });
    if (params.get("view") === "gaps") {
      const year = Number(params.get("year"));
      if (!Number.isInteger(year) || year < 2000 || year > 2100) return Response.json({ error: "Enter a valid financial year." }, { status: 400 });
      // Gap detection sorts voucher numbers itself. Scan the built-in _id index
      // so Mongo never sorts large source payloads in its limited memory.
      const documents = await db.collection("dispatch_documents").find({ voucherDate: { $gte: `${year}-04-01` < dispatchProgressFrom ? dispatchProgressFrom : `${year}-04-01`, $lt: `${year + 1}-04-01` } }, { ...readOptions, hint: { _id: 1 }, projection: { company: 1, companyKey: 1, voucherTypeName: 1, voucherNumber: 1, voucherDate: 1 } }).sort({ _id: 1 }).limit(20001).toArray();
      return Response.json({ series: dispatchSequenceGaps(documents.slice(0, 20000)), truncated: documents.length > 20000 }, { headers: { "Cache-Control": "no-store" } });
    }
    const filter = { voucherDate: { $eq: date, $gte: dispatchProgressFrom }, sourcePresent: true };
    const [rows, counts] = await Promise.all([
      db.collection("dispatch_lines").find(filter, { ...readOptions, collation: { locale: 'en', numericOrdering: true }, projection: { erpOrderEvidence: 1, quantityRole: 1, unit: 1, reviewHold: 1, invoiceContext: 1, detailedJsonMapping: 1, detailedSalesImportId: 1, existingDocumentCandidates: 1, postingStatus: 1, lastTechnicalError: 1, evaluatedAt: 1, verifiedAt: 1, companyKey: 1, voucherGuid: 1, voucherNumber: 1, voucherTypeName: 1, voucherDate: 1, partyName: 1, itemName: 1, description: 1, quantity: 1, quantityText: 1, rate: 1, challanNo: 1, linkedDnNos: 1, jobReference: 1, sourceLineIndex: 1, processingState: 1, flags: 1, erpTransactionId: 1 } }).sort({ companyKey: 1, voucherTypeName: 1, voucherNumber: 1, voucherGuid: 1, sourceLineIndex: 1, lineIdentity: 1, _id: 1 }).limit(501).toArray(),
      db.collection("dispatch_lines").aggregate([{ $match: { ...filter, quantityRole: { $ne: 'charge_only' } } }, { $group: { _id: "$processingState", count: { $sum: 1 } } }], readOptions).toArray(),
    ]);
    return Response.json({ date, rows: rows.slice(0, 500).map(({ _id, ...row }) => ({ id: String(_id), ...row, postingStatus: dispatchPostingStatus(row) })), truncated: rows.length > 500, states: Object.fromEntries(counts.map(row => [row._id, row.count])) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return errorResponse(error); }
}
