import "server-only";
import { auditSourceSummary } from './dispatch-audit-source.mjs';

function safeValue(value, depth = 0) {
  if (depth > 5) return "[truncated]";
  if (value == null || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") return value.slice(0, 4000);
  if (Array.isArray(value)) return value.slice(0, 100).map((item) => safeValue(item, depth + 1));
  if (typeof value === "object") {
    return Object.fromEntries(Object.entries(value).slice(0, 100).filter(([key]) => !/token|secret|authorization|api.?key/i.test(key)).map(([key, item]) => [key, safeValue(item, depth + 1)]));
  }
  return String(value).slice(0, 1000);
}

export async function appendDispatchAudit(db, line, event) {
  const at = event.at || new Date();
  const audit = {
    at,
    timestamp: at,
    syncId: line.syncId || null,
    bridgeId: line.bridgeId || null,
    lineId: line._id || line.id || null,
    companyKey: line.companyKey || "",
    sourceDoc: line.voucherGuid || "",
    docType: line.voucherTypeName || "",
    docNo: line.voucherNumber || "",
    date: line.voucherDate || "",
    client: line.partyName || "",
    lineItemRef: line.lineIdentity || "",
    extractedFields: safeValue(auditSourceSummary(line.sourceOriginal || line.sourceSnapshot || line.source || {})),
    ruleResult: event.ruleResult ?? line.ruleResult ?? "",
    postingRuleAudit: safeValue(line.postingRuleAudit || []),
    appliedStandingInstructions: safeValue(line.appliedStandingInstructions || []),
    clientAliasEvidence: safeValue(line.clientAliasEvidence || null),
    postingProvenance: safeValue(line.postingProvenance || null),
    flags: safeValue(event.flags ?? line.flags ?? []),
    overrideApplied: Boolean(line.overrides && (Object.keys(line.overrides.values || {}).length || line.overrides.quantitySplits?.length || line.overrides.confirmQuantityException)),
    overrideValue: safeValue(line.overrides ? { values: line.overrides.values || {}, quantitySplits: line.overrides.quantitySplits || [], confirmQuantityException: Boolean(line.overrides.confirmQuantityException), note: line.overrides.note || "" } : null),
    overrideField: line.overrides ? [...Object.keys(line.overrides.values || {}), ...(line.overrides.quantitySplits?.length ? ["quantitySplits"] : []), ...(line.overrides.confirmQuantityException ? ["confirmQuantityException"] : [])].join(",") : "",
    overriddenBy: line.overrides?.by || null,
    overrideAt: line.overrides?.at || null,
    apiCall: safeValue(event.apiCall || null),
    apiResponse: safeValue(event.apiResponse || null),
    outcome: event.outcome || event.state || line.processingState || "",
    transactionId: event.transactionId ?? line.erpTransactionId ?? null,
    resolved: event.resolved ?? ["POSTED", "ALREADY_RECORDED", "REJECTED"].includes(event.outcome || event.state || line.processingState),
    actor: safeValue(event.actor || { type: "system" }),
    message: String(event.message || "").slice(0, 2000),
    attemptId: event.attemptId || line.attemptId || null,
  };
  await Promise.all([
    db.collection("dispatch_audit").insertOne(audit),
    line._id ? db.collection("dispatch_lines").updateOne(
      { _id: line._id },
      { $push: { events: { at, state: audit.outcome, message: audit.message, actor: audit.actor, attemptId: audit.attemptId } } },
    ) : Promise.resolve(),
  ]);
  return audit;
}
