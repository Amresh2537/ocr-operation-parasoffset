import { scheduleMongoRead } from '@/lib/mongo-work.mjs';
import { database } from "@/lib/mongodb";
import { isBridgeTokenConfigured } from "@/lib/dispatch-bridge";
import { canAccessDispatch } from "@/lib/mode";
import { errorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request) {
  if (!(await canAccessDispatch())) return Response.json({ error: "Dispatch administrator access required." }, { status: 403 });
  try {
    const db = await database({ ensureIndexes: false, interactive: true });
    const todayInIndia = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const todayStart = new Date(`${todayInIndia}T00:00:00+05:30`);
    const [documents, lines, review, technical, autoPostedToday, posted, settings, runs, recentDocuments, reviewRows, stateCounts, auditRows, commands, entryRows] = await Promise.all([
      () => db.collection("dispatch_documents").countDocuments({}),
      () => db.collection("dispatch_lines").countDocuments({ sourcePresent: true }),
      () => db.collection("dispatch_lines").countDocuments({ processingState: { $in: ["UNPROCESSED", "REVIEW_REQUIRED", "READY_TO_POST", "SOURCE_CHANGED_AFTER_POST", "SOURCE_CANCELLED", "SOURCE_REMOVED"] }, sourcePresent: true }),
      () => db.collection("dispatch_lines").countDocuments({ processingState: { $in: ["ERROR", "VERIFICATION_REQUIRED", "POSTING"] }, sourcePresent: true }),
      () => db.collection("dispatch_audit").countDocuments({ outcome: "POSTED", timestamp: { $gte: todayStart }, "actor.type": { $in: ["bridge", "maintenance", "system"] } }),
      () => db.collection("dispatch_lines").countDocuments({ processingState: { $in: ["POSTED", "ALREADY_RECORDED"] } }),
      () => db.collection("dispatch_settings").find({ _id: /^tally:/ }).sort({ updatedAt: -1 }).limit(10).toArray(),
      () => db.collection("dispatch_sync_runs").find({}).sort({ startedAt: -1 }).limit(25).toArray(),
      () => db.collection("dispatch_documents").find({}, { projection: { voucherGuid: 1, voucherTypeName: 1, voucherNumber: 1, voucherDate: 1, partyName: 1, alterId: 1, documentState: 1, lines: 1, sourceUpdatedAt: 1 } }).sort({ sourceUpdatedAt: -1 }).limit(30).toArray(),
      () => db.collection("dispatch_lines").find({"$or": [{"processingState": {"$in": ["UNPROCESSED", "REVIEW_REQUIRED", "READY_TO_POST", "SOURCE_CANCELLED", "SOURCE_REMOVED", "ERROR", "VERIFICATION_REQUIRED", "POSTING", "SOURCE_CHANGED_AFTER_POST"]}}, {"processingState": {"$in": ["POSTED", "ALREADY_RECORDED"]}, "flags.severity": "visibility"}]}, { projection: { voucherGuid: 1, voucherTypeName: 1, voucherNumber: 1, voucherDate: 1, partyName: 1, lineIdentity: 1, sourceLineIndex: 1, itemName: 1, description: 1, quantity: 1, quantityText: 1, unit: 1, rate: 1, amount: 1, poNumber: 1, jobReference: 1, lotReference: 1, serialReference: 1, challanNo: 1, linkedDnNos: 1, processingState: 1, sourcePresent: 1, sourceAlterId: 1, updatedAt: 1, version: 1, flags: 1, ruleResult: 1, erpCandidates: 1, candidateOrders: 1, suggestedMatch: 1, automaticMatch: 1, evaluatedAt: 1, overrides: 1, reportOnly: 1, syncMode: 1, lastTechnicalError: 1, proposedPayloads: 1, existingDispatch: 1, erpTransactions: 1, verifiedAt: 1, erpTransactionId: 1 } }).sort({ updatedAt: -1 }).limit(150).toArray(),
      () => db.collection("dispatch_lines").aggregate([{ $group: { _id: "$processingState", count: { $sum: 1 } } }]).toArray(),
      () => db.collection("dispatch_audit").find({}, { projection: { timestamp: 1, lineId: 1, syncId: 1, sourceDoc: 1, docType: 1, docNo: 1, date: 1, client: 1, lineItemRef: 1, extractedFields: 1, ruleResult: 1, flags: 1, overrideApplied: 1, overrideField: 1, overrideValue: 1, overriddenBy: 1, overrideAt: 1, apiCall: 1, apiResponse: 1, outcome: 1, transactionId: 1, resolved: 1, message: 1 } }).sort({ timestamp: -1 }).limit(150).toArray(),
      () => db.collection("dispatch_sync_commands").find({}).sort({ requestedAt: -1 }).limit(10).toArray(),
      () => db.collection("dispatch_lines").find({}, { projection: { voucherGuid: 1, voucherTypeName: 1, voucherNumber: 1, voucherDate: 1, partyName: 1, lineIdentity: 1, sourceLineIndex: 1, itemName: 1, description: 1, quantity: 1, quantityText: 1, unit: 1, rate: 1, amount: 1, poNumber: 1, jobReference: 1, lotReference: 1, serialReference: 1, challanNo: 1, linkedDnNos: 1, processingState: 1, sourcePresent: 1, sourceAlterId: 1, updatedAt: 1, version: 1, flags: 1, ruleResult: 1, erpCandidates: 1, candidateOrders: 1, suggestedMatch: 1, automaticMatch: 1, evaluatedAt: 1, overrides: 1, reportOnly: 1, syncMode: 1, lastTechnicalError: 1, proposedPayloads: 1, existingDispatch: 1, erpTransactions: 1, verifiedAt: 1, erpTransactionId: 1 } }).sort({ updatedAt: -1 }).limit(150).toArray(),
    ].map(work => scheduleMongoRead(work, { priority: 'interactive', signal: request?.signal })));
    const serializedRuns = runs.map(({ _id, ...item }) => ({ id: _id.toString(), ...item }));
    const lastRun = serializedRuns[0] || null;
    const staleAfterMinutes = Math.max(15, Number(process.env.DISPATCH_STALE_BRIDGE_MINUTES) || 45);
    const connections = settings.map(({ _id, ...item }) => ({ id: _id, ...item, stale: !item.lastAttemptAt || Date.now() - new Date(item.lastAttemptAt).getTime() > staleAfterMinutes * 60_000 }));
    return Response.json({
      configured: {
        enabled: String(process.env.DISPATCH_ENABLED).toLowerCase() === "true",
        token: isBridgeTokenConfigured(),
        company: Boolean(process.env.TALLY_COMPANY_NAME?.trim()),
        companyName: process.env.TALLY_COMPANY_NAME?.trim() || "",
        writesEnabled: String(process.env.DISPATCH_WRITE_ENABLED).toLowerCase() === "true",
        writeMode: process.env.ERP_DISPATCH_WRITE_MODE || "legacy-batch",
      },
      stats: { documents, lines, review, technical, autoPostedToday, posted, states: Object.fromEntries(stateCounts.map((item) => [item._id || "UNKNOWN", item.count])) },
      connections,
      lastRun,
      runs: serializedRuns,
      documents: recentDocuments.map(({ _id, lines: sourceLines, ...item }) => ({ id: _id.toString(), ...item, lineCount: Array.isArray(sourceLines) ? sourceLines.length : 0 })),
      entryRows: entryRows.map(({ _id, ...item }) => ({ id: _id.toString(), ...item })),
      reviewRows: reviewRows.map(({ _id, ...item }) => ({ id: _id.toString(), ...item })),
      auditRows: auditRows.map(({ _id, ...item }) => ({ id: _id.toString(), ...item })),
      commands: commands.map(({ _id, ...item }) => ({ id: _id.toString(), ...item })),
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return errorResponse(error); }
}
