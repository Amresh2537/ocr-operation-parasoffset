import "server-only";

import { randomUUID } from "node:crypto";
import { ObjectId } from "mongodb";
import { dispatchSourceReferences } from "../../bridge/dispatch-references.mjs";
import { appendDispatchAudit } from "./dispatch-audit";
import { DispatchApiError, checkDispatchDuplicate, dispatchWriteMode, dispatchWritesEnabled, getDispatchTransaction, findErpJobCards, findFmsEntries, listDispatchTransactions, lookupCandidatesForLine, listDispatchOrders, recordDispatchPayloads, verifyDispatchPayloads, } from "./dispatch-erp-client";
import { DISPATCH_FLAG_REASONS, dispatchMatchSuggestion, evaluateDispatchRules, splitChallanNumbers, transactionMatchesPayload, transactionsCoveredByPayloads } from "./dispatch-rules.mjs";

const TERMINAL_STATES = new Set(["POSTED", "ALREADY_RECORDED", "REJECTED", "SOURCE_CANCELLED", "SOURCE_OPTIONAL", "SOURCE_REMOVED"]);
const OPEN_STATES = new Set(["UNPROCESSED", "REVIEW_REQUIRED", "READY_TO_POST", "ERROR"]);

function objectId(value) {
  if (!ObjectId.isValid(String(value || ""))) throw Object.assign(new Error("Invalid dispatch line ID."), { status: 400 });
  return new ObjectId(String(value));
}

function actorValue(actor) {
  if (!actor) return { type: "system" };
  return { type: actor.type || "user", userId: actor.userId ? String(actor.userId) : undefined, phone: actor.phone ? String(actor.phone) : undefined, ...(actor.runId ? { runId: String(actor.runId) } : {}) };
}

function effectiveSource(line) {
  return dispatchSourceReferences(line);
}

function dateDistance(left, right) {
  const a = new Date(`${left}T00:00:00Z`).getTime();
  const b = new Date(`${right}T00:00:00Z`).getTime();
  return Number.isFinite(a) && Number.isFinite(b) ? Math.round(Math.abs(a - b) / 86_400_000) : null;
}

async function localConflictsForLine(db, line, source) {
  const conflicts = [];
  const linkedPair = other => {
    const currentDn = /delivery|^dn$/i.test(source.voucherTypeName || '');
    const otherDn = /delivery|^dn$/i.test(other.voucherTypeName || '');
    if (currentDn === otherDn) return false;
    const dn = currentDn ? source : other;
    const invoice = currentDn ? other : source;
    return String(invoice.linkedDnNos || '').split(/[\s,]+/).includes(dn.voucherNumber)
      && invoice.voucherDate >= dn.voucherDate;
  };
  if (line.serialReference && line.jobReference && line.quantity != null) {
    const reusedRows = await db.collection("dispatch_lines").find({
      _id: { $ne: line._id },
      companyKey: line.companyKey,
      serialReference: line.serialReference,
      jobReference: line.jobReference,
      quantity: line.quantity,
      voucherGuid: { $ne: line.voucherGuid },
      processingState: { $nin: ["REJECTED", "SOURCE_CANCELLED", "SOURCE_OPTIONAL", "SOURCE_REMOVED"] },
    }, { projection: { _id: 1, voucherNumber: 1, voucherTypeName: 1, voucherDate: 1, linkedDnNos: 1 } }).limit(101).toArray();
    const reused = reusedRows.find(other => !linkedPair(other)) || (reusedRows.length === 101 ? reusedRows[0] : null);
    if (reused) {
      conflicts.push({ kind: "SNO_REUSE", lineId: reused._id, voucherNumber: reused.voucherNumber });
      if (String(line.voucherTypeName || "").toLowerCase().includes("delivery")) conflicts.push({ kind: "ITEM_DIFFERENT_DN", lineId: reused._id, voucherNumber: reused.voucherNumber });
    }
  }
  if (source.challanNo) {
    const sameChallan = await db.collection("dispatch_lines").find({
      _id: { $ne: line._id }, companyKey: line.companyKey, challanNo: source.challanNo, voucherGuid: { $ne: line.voucherGuid },
    }, { projection: { voucherDate: 1, voucherNumber: 1, voucherTypeName: 1, linkedDnNos: 1 } }).limit(10).toArray();
    for (const item of sameChallan) {
      if (linkedPair(item)) continue;
      const distance = dateDistance(source.voucherDate, item.voucherDate);
      if (distance === 1) conflicts.push({ kind: "CHALLAN_DATE_SOFT", voucherNumber: item.voucherNumber });
      if (distance != null && distance > 1) conflicts.push({ kind: "CHALLAN_DATE_HARD", voucherNumber: item.voucherNumber });
    }
  }
  return conflicts;
}

async function linkedDnConflicts(db, line, source) {
  const refs = String(source.linkedDnNos || "").split(/[\s,]+/).map((item) => item.trim()).filter(Boolean);
  if (!refs.length) return { conflicts: [], linkedChallans: [] };
  const conflicts = [];
  const linkedChallans = [];
  for (const reference of refs.slice(0, 20)) {
    const localDn = await db.collection("dispatch_documents").findOne({ companyKey: line.companyKey, voucherNumber: reference }, { projection: { challanNo: 1, documentState: 1 } });
    const challan = localDn?.challanNo || reference;
    linkedChallans.push(challan);
    const transactions = await listDispatchTransactions({ challanNo: challan });
    if (!transactions.length) {
      const single = await getDispatchTransaction(challan);
      if (single) transactions.push(single);
    }
    if (!transactions.length && !localDn) conflicts.push({ kind: "DN_MISSING", reference });
    else if (!transactions.length && localDn) conflicts.push({ kind: "DN_PENDING", reference });
    else if (refs.length === 1 && transactions.length === 1 && Number(transactions[0].dispatchQty) !== Number(source.quantity)) conflicts.push({ kind: "DN_QTY_MISMATCH", reference, dnQty: transactions[0].dispatchQty });
  }
  return { conflicts, linkedChallans };
}

async function lineRecord(db, id) {
  return db.collection("dispatch_lines").findOne({ _id: objectId(id) });
}

async function transition(db, line, set, audit) {
  const version = Number(line.version || 0);
  const next = { ...line, ...set, version: version + 1, updatedAt: new Date() };
  const result = await db.collection("dispatch_lines").updateOne(
    { _id: line._id, version: version === 0 ? { $in: [null, 0] } : version },
    { $set: { ...set, version: version + 1, updatedAt: next.updatedAt } },
  );
  if (!result.modifiedCount) throw Object.assign(new Error("This dispatch row changed in another session. Refresh and review the latest state."), { status: 409 });
  if (audit) await appendDispatchAudit(db, next, audit);
  return next;
}

function integrationFlag(error) {
  return [{ code: "integration_not_configured", severity: "technical", reason: String(error.message || DISPATCH_FLAG_REASONS.integration_not_configured).slice(0, 1000) }];
}

export async function evaluateDispatchLine(db, id, { actor, autoPost = false, linkedDnQuantityVerified = false, strictDocument = false, verifiedLinkedDnPayloads = [] } = {}) {
  let line = await lineRecord(db, id);
  if (!line) throw Object.assign(new Error("Dispatch line not found."), { status: 404 });
  if (TERMINAL_STATES.has(line.processingState)) return line;
  if (!OPEN_STATES.has(line.processingState) && line.processingState !== "VERIFICATION_REQUIRED") return line;
  if (line.processingState === "VERIFICATION_REQUIRED") return line;
  const source = effectiveSource(line);
  const recoveredSource = dispatchSourceReferences({ ...line, overrides: undefined });
  const recoveredFields = Object.fromEntries(['jobReference', 'serialReference', 'challanNo', 'linkedDnNos']
    .filter(field => (!String(line[field] || '').trim() || (field === 'serialReference' && line[field] === '-')) && recoveredSource[field])
    .map(field => [field, recoveredSource[field]]));
  try {
    let transactions = source.challanNo ? await listDispatchTransactions({ challanNo: source.challanNo })
      : source.voucherNumber ? await listDispatchTransactions({ invoiceNo: source.voucherNumber }) : [];
    if (source.challanNo && !transactions.length) {
      const single = await getDispatchTransaction(source.challanNo);
      if (single) transactions = [single];
    }
    let evaluation = evaluateDispatchRules({ source, transactions, overrides: line.overrides || {}, strictDocument });
    let orders = [], jobCards = [], jobEntries = [];
    if (!evaluation.duplicate) {
      const [lookup, localConflicts, dnResult] = await Promise.all([
        lookupCandidatesForLine(line), localConflictsForLine(db, line, source), linkedDnConflicts(db, line, source),
      ]);
      ({ orders, jobCards, jobEntries } = lookup);
      const challans = splitChallanNumbers(source.challanNo);
      if (challans.length > 1 && !transactions.length) {
        const individual = await Promise.all(challans.map(challanNo => listDispatchTransactions({ challanNo })));
        if (individual.some(rows => rows.length)) localConflicts.push({ kind: 'MULTI_CHALLAN_PARTIAL' });
      }
      const sourceForRules = dnResult.linkedChallans.length ? { ...source, linkedDnNos: dnResult.linkedChallans.join(', ') } : source;
      evaluation = evaluateDispatchRules({ source: sourceForRules, orders, jobEntries, transactions, localConflicts: [...localConflicts, ...dnResult.conflicts], overrides: line.overrides || {}, missingJobInvoiceMode: process.env.DISPATCH_MISSING_JOB_INVOICE_MODE || 'automatic', linkedDnQuantityVerified, strictDocument });
      // Only the uniquely matched job needs an FMS read. Do not download a
      // fiscal year or query every client job to suggest a missing S.No.
      if (!source.jobReference && !source.jobCardNo && !source.serialReference && !jobEntries.length && evaluation.matchedOrders.length === 1) {
        try { jobEntries = await findFmsEntries({ jobNo: evaluation.matchedOrders[0].jobCardNo }); }
        catch { /* Order suggestions still work if optional FMS enrichment fails. */ }
      }
    }
    const suggestedMatch = dispatchMatchSuggestion(source, evaluation.matchedOrders, jobEntries);
    let duplicateCheck = null;
    if (evaluation.payloads.length) {
      const first = evaluation.payloads[0];
      duplicateCheck = await checkDispatchDuplicate({
        challanNo: first.challanNo,
        invoiceNo: first.invoiceNo || undefined,
        dnNo: first.dnNo || undefined,
      });
      const coarseDuplicate = duplicateCheck && (duplicateCheck.challanExists || duplicateCheck.invoiceExists || duplicateCheck.dnExists);
      if (coarseDuplicate && evaluation.outcome !== "ALREADY_RECORDED") {
        const siblings = await db.collection("dispatch_lines").find({ companyKey: line.companyKey, voucherGuid: line.voucherGuid, _id: { $ne: line._id }, processingState: { $in: ["POSTED", "ALREADY_RECORDED"] } }, { projection: { proposedPayloads: 1 } }).toArray();
        const knownPayloads = [...siblings.flatMap((sibling) => sibling.proposedPayloads || []), ...(strictDocument && linkedDnQuantityVerified ? verifiedLinkedDnPayloads : [])];
        const knownSiblingTransactions = strictDocument
          ? transactions.length > 0 && transactions.every(transaction => knownPayloads.some(payload => transactionMatchesPayload(transaction, payload, { strictDocument: true })))
          : transactionsCoveredByPayloads(transactions, knownPayloads);
        if (!knownSiblingTransactions) {
          evaluation.flags.push({ code: "multi_chalan_dedup_gap", severity: "block", reason: DISPATCH_FLAG_REASONS.multi_chalan_dedup_gap });
          evaluation.outcome = "REVIEW_REQUIRED";
        }
      }
    }
    const now = new Date();
    line = await transition(db, line, {
      ...recoveredFields,
      processingState: evaluation.outcome,
      ruleResult: evaluation.ruleResult,
      flags: evaluation.flags,
      erpCandidates: evaluation.matchedOrders,
      suggestedMatch,
      automaticMatch: evaluation.automaticMatch || null,
      reviewAutomationVersion: 1,
      ...(evaluation.existingTransaction ? { erpTransactionId: evaluation.existingTransaction.id ?? null,
        existingDispatch: Object.fromEntries(['id', 'invoiceNo', 'challanNo', 'dispatchQty', 'itemName', 'jobCardNo', 'dispatchDate'].map(field => [field, evaluation.existingTransaction[field]])), verifiedAt: now } : {}),
      candidateOrders: [...evaluation.matchedOrders, ...orders.filter(order => !evaluation.matchedOrders.some(match => String(match.id) === String(order.id)))].slice(0, 100),
      jobCardLookup: jobCards,
      fmsEntryLookup: jobEntries,
      proposedPayloads: evaluation.payloads,
      duplicateCheck,
      evaluatedAt: now,
      lastTechnicalError: "",
    }, {
      actor: actorValue(actor),
      outcome: evaluation.outcome,
      ruleResult: evaluation.ruleResult,
      flags: evaluation.flags,
      message: `Deterministic dispatch evaluation completed with ${evaluation.ruleResult}.`,
      resolved: evaluation.outcome === "ALREADY_RECORDED",
      apiResponse: evaluation.existingTransaction ? { existingDispatch: evaluation.existingTransaction } : null,
    });
    if (evaluation.outcome === "READY_TO_POST" && autoPost && !line.reportOnly && line.syncMode === "LIVE" && dispatchWritesEnabled()) {
      return postDispatchLine(db, line._id, { actor: actor || { type: "system" }, expectedVersion: line.version });
    }
    return line;
  } catch (error) {
    if (error?.status === 409 && /changed in another session/i.test(error.message)) throw error;
    return transition(db, line, {
      processingState: "ERROR",
      reviewAutomationVersion: 1,
      flags: integrationFlag(error),
      lastTechnicalError: String(error.message || error).slice(0, 1000),
      evaluatedAt: new Date(),
    }, {
      actor: actorValue(actor), outcome: "ERROR", flags: integrationFlag(error), message: `Dispatch evaluation failed: ${String(error.message || error).slice(0, 900)}`, resolved: false,
    });
  }
}

export async function processDispatchLines(db, ids, { actor = { type: "system" }, autoPost = true, concurrency = 3 } = {}) {
  const queue = [...new Set((ids || []).map(String))];
  const results = [];
  async function worker() {
    while (queue.length) {
      const id = queue.shift();
      try {
        const line = await evaluateDispatchLine(db, id, { actor, autoPost });
        results.push({ id, state: line.processingState });
      } catch (error) {
        results.push({ id, state: "ERROR", error: String(error.message || error) });
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(Math.max(1, concurrency), queue.length || 1) }, () => worker()));
  return results;
}

async function duplicateBeforeWrite(payloads, knownSiblingPayloads = [], options = {}) {
  const verification = await verifyDispatchPayloads(payloads, options);
  if (verification.complete) return { duplicate: true, verification };
  for (const payload of payloads) {
    const coarse = await checkDispatchDuplicate({ challanNo: payload.challanNo, invoiceNo: payload.invoiceNo || undefined, dnNo: payload.dnNo || undefined });
    if (coarse && (coarse.challanExists || coarse.invoiceExists || coarse.dnExists)) {
      let existing = await listDispatchTransactions({ challanNo: payload.challanNo });
      if (!existing.length) {
        const single = await getDispatchTransaction(payload.challanNo);
        if (single) existing = [single];
      }
      const accountedFor = options.strictDocument
        ? existing.length > 0 && existing.every(transaction => [...payloads, ...knownSiblingPayloads].some(payload => transactionMatchesPayload(transaction, payload, options)))
        : transactionsCoveredByPayloads(existing, [...payloads, ...knownSiblingPayloads]);
      if (!accountedFor || verification.verified.length) return { duplicate: false, conflict: true, verification, coarse };
    }
  }
  return { duplicate: false, conflict: false, verification };
}

export async function postDispatchLine(db, id, { actor, expectedVersion } = {}) {
  let line = await lineRecord(db, id);
  if (!line) throw Object.assign(new Error("Dispatch line not found."), { status: 404 });
  const siblings = await db.collection("dispatch_lines").countDocuments({ companyKey: line.companyKey, voucherGuid: line.voucherGuid, sourcePresent: true, processingState: { $nin: ["SOURCE_REMOVED", "SOURCE_CANCELLED", "SOURCE_OPTIONAL"] } });
  if (siblings > 1) {
    const results = await postDispatchVoucher(db, line.companyKey, line.voucherGuid, { actor, expectedLineId: line._id, expectedVersion });
    return results.find((item) => String(item._id) === String(line._id)) || results[0];
  }
  if (line.processingState === "POSTED" || line.processingState === "ALREADY_RECORDED") return line;
  if (line.processingState === "VERIFICATION_REQUIRED") throw Object.assign(new Error("Verify the previous ERP write outcome before attempting another write."), { status: 409 });
  if (line.processingState !== "READY_TO_POST") throw Object.assign(new Error("This dispatch row is not ready to post. Resolve its review flags first."), { status: 409 });
  if (expectedVersion !== undefined && Number(expectedVersion) !== Number(line.version || 0)) throw Object.assign(new Error("This dispatch row changed in another session. Refresh before posting."), { status: 409 });
  if (line.reportOnly || line.syncMode !== "LIVE") throw Object.assign(new Error("Report-only/backfill rows cannot be posted to ERP."), { status: 409 });
  if (!dispatchWritesEnabled()) throw Object.assign(new Error("Dispatch writes are disabled on the hosted server."), { status: 503 });
  const payloads = Array.isArray(line.proposedPayloads) ? line.proposedPayloads : [];
  if (!payloads.length) throw Object.assign(new Error("No verified ERP payload exists for this row."), { status: 409 });

  const attemptId = randomUUID();
  line = await transition(db, line, {
    processingState: "POSTING",
    attemptId,
    writeIntentAt: new Date(),
    writeMode: dispatchWriteMode(),
    writePayloads: payloads,
  }, { actor: actorValue(actor), outcome: "POSTING", attemptId, apiCall: { endpoint: dispatchWriteMode() === "legacy-batch" ? "/api/dispatch/record" : "/api/dispatch-service/transactions", payloads }, message: "ERP write intent persisted before network request.", resolved: false });

  try {
    const duplicate = await duplicateBeforeWrite(payloads);
    if (duplicate.duplicate) {
      const transactions = duplicate.verification.verified;
      return transition(db, line, {
        processingState: "ALREADY_RECORDED",
        erpTransactions: transactions,
        erpTransactionId: transactions[0]?.id || null,
        verifiedAt: new Date(),
      }, { actor: actorValue(actor), outcome: "ALREADY_RECORDED", attemptId, apiResponse: duplicate, transactionId: transactions[0]?.id, message: "An exact ERP transaction already exists; duplicate write skipped.", resolved: true });
    }
    if (duplicate.conflict) {
      const flags = [...(line.flags || []), { code: "multi_chalan_dedup_gap", severity: "block", reason: DISPATCH_FLAG_REASONS.multi_chalan_dedup_gap }];
      return transition(db, line, { processingState: "REVIEW_REQUIRED", flags, duplicateCheck: duplicate.coarse }, { actor: actorValue(actor), outcome: "REVIEW_REQUIRED", attemptId, flags, apiResponse: duplicate.coarse, message: "ERP number conflict requires review; no write was sent.", resolved: false });
    }

    const response = await recordDispatchPayloads(payloads, { idempotencyKey: attemptId });
    const verification = await verifyDispatchPayloads(payloads);
    if (verification.complete) {
      return transition(db, line, {
        processingState: "POSTED",
        erpResponse: response,
        erpTransactions: verification.verified,
        erpTransactionId: verification.verified[0]?.id || response.body?.result?.[0]?.id || response.body?.id || null,
        verifiedAt: new Date(),
      }, { actor: actorValue(actor), outcome: "POSTED", attemptId, apiResponse: response, transactionId: verification.verified[0]?.id, message: "ERP write completed and was verified by natural key.", resolved: true });
    }
    return transition(db, line, {
      processingState: "VERIFICATION_REQUIRED",
      erpResponse: response,
      verificationMissing: verification.missing,
      lastTechnicalError: "ERP accepted the request but the transaction could not yet be verified.",
    }, { actor: actorValue(actor), outcome: "VERIFICATION_REQUIRED", attemptId, apiResponse: response, message: "Write response received, but read-after-write verification did not find every line. Automatic resend is blocked.", resolved: false });
  } catch (error) {
    let verification = null;
    try { verification = await verifyDispatchPayloads(payloads); } catch { /* verification service may also be unavailable */ }
    if (verification?.complete) {
      return transition(db, line, {
        processingState: "POSTED",
        erpTransactions: verification.verified,
        erpTransactionId: verification.verified[0]?.id || null,
        verifiedAt: new Date(),
      }, { actor: actorValue(actor), outcome: "POSTED", attemptId, apiResponse: { recoveredAfterError: String(error.message || error), verification }, transactionId: verification.verified[0]?.id, message: "ERP response failed, but the transaction was found by verification. No resend occurred.", resolved: true });
    }
    const isConflict = error instanceof DispatchApiError && error.status === 409;
    const flags = isConflict ? [...(line.flags || []), { code: "write_409_unclassified", severity: "block", reason: DISPATCH_FLAG_REASONS.write_409_unclassified }] : line.flags || [];
    return transition(db, line, {
      processingState: isConflict ? "REVIEW_REQUIRED" : "VERIFICATION_REQUIRED",
      flags,
      lastTechnicalError: String(error.message || error).slice(0, 1000),
      erpError: { code: error.code || "WRITE_ERROR", status: error.status || 500, message: String(error.message || error).slice(0, 1000) },
    }, { actor: actorValue(actor), outcome: isConflict ? "REVIEW_REQUIRED" : "VERIFICATION_REQUIRED", attemptId, flags, apiResponse: { error: String(error.message || error), status: error.status, verification }, message: isConflict ? "ERP conflict could not be classified; human review required." : "ERP write outcome is unknown. Automatic resend is blocked until verification.", resolved: false });
  }
}

export async function postDispatchVoucher(db, companyKey, voucherGuid, { actor, expectedLineId, expectedVersion, receivedPushRunId, verifiedLinkedDnPayloads = [] } = {}) {
  let receivedPushAuthorized = false;
  if (receivedPushRunId) {
    const run = await db.collection('dispatch_push_runs').findOne({ _id: 'received-push', runId: receivedPushRunId, status: 'BUSY' });
    const selected = run?.queue?.[run.cursor];
    receivedPushAuthorized = selected?.companyKey === companyKey && selected?.voucherGuid === voucherGuid;
    if (!receivedPushAuthorized) throw Object.assign(new Error('This voucher is not authorized by the active received-data push run.'), { status: 409 });
  }
  const verificationOptions = { strictDocument: receivedPushAuthorized };
  const lines = await db.collection("dispatch_lines").find({ companyKey, voucherGuid, sourcePresent: true, processingState: { $nin: ["SOURCE_REMOVED", "SOURCE_CANCELLED", "SOURCE_OPTIONAL"] } }).sort({ sourceLineIndex: 1 }).toArray();
  if (!lines.length) throw Object.assign(new Error("No dispatch lines exist for this voucher."), { status: 404 });
  const selected = expectedLineId && lines.find((line) => String(line._id) === String(expectedLineId));
  if (expectedLineId && (!selected || Number(selected.version || 0) !== Number(expectedVersion))) throw Object.assign(new Error("This dispatch row changed. Refresh before posting."), { status: 409 });
  const readyLines = lines.filter((line) => line.processingState === "READY_TO_POST");
  if (!readyLines.length || (selected && selected.processingState !== "READY_TO_POST")) throw Object.assign(new Error("No selected voucher line is ready to post."), { status: 409 });
  if (lines.some((line) => line.processingState === "SOURCE_CHANGED_AFTER_POST")) throw Object.assign(new Error("A previously posted source line changed in Tally. Reconcile that ERP entry before posting this voucher."), { status: 409 });
  if (lines.some((line) => ["POSTING", "VERIFICATION_REQUIRED"].includes(line.processingState))) throw Object.assign(new Error("Verify the previous ERP write outcome for every voucher line before attempting another write."), { status: 409 });
  if (!receivedPushAuthorized && readyLines.some((line) => line.reportOnly || line.syncMode !== "LIVE")) throw Object.assign(new Error("Report-only or backfill vouchers cannot post to ERP."), { status: 409 });
  if (!dispatchWritesEnabled()) throw Object.assign(new Error("Dispatch writes are disabled on the hosted server."), { status: 503 });
  const payloads = readyLines.flatMap((line) => line.proposedPayloads || []);
  if (receivedPushAuthorized) {
    const keys = payloads.map(payload => JSON.stringify([payload.challanNo, payload.invoiceNo, payload.dnNo, payload.jobCardNo, payload.itemName, payload.dispatchQty]));
    if (new Set(keys).size !== keys.length) throw Object.assign(new Error('Repeated indistinguishable item payloads require manual allocation before pushing.'), { status: 409 });
  }
  if (readyLines.some((line) => !Array.isArray(line.proposedPayloads) || !line.proposedPayloads.length)) throw Object.assign(new Error("A verified ERP payload is missing for a ready voucher line."), { status: 409 });
  if (new Set(payloads.map((item) => item.challanNo)).size !== 1) throw Object.assign(new Error("A batch voucher must have one consistent challan number."), { status: 409 });
  if (lines.length > 1 && dispatchWriteMode() !== "legacy-batch") throw Object.assign(new Error("Multi-item vouchers require the legacy batch dispatch contract."), { status: 503 });
  const knownSiblingPayloads = [...lines.filter((line) => ["POSTED", "ALREADY_RECORDED"].includes(line.processingState)).flatMap((line) => line.proposedPayloads || []), ...(receivedPushAuthorized ? verifiedLinkedDnPayloads : [])];
  const attemptId = randomUUID();
  const locked = await db.collection("dispatch_documents").findOneAndUpdate(
    { companyKey, voucherGuid, $or: [{ writeLock: { $exists: false } }, { "writeLock.expiresAt": { $lt: new Date() } }] },
    { $set: { writeLock: { attemptId, expiresAt: new Date(Date.now() + 5 * 60_000) } } },
    { returnDocument: "after" },
  );
  if (!locked) throw Object.assign(new Error("Another write attempt is in progress for this voucher."), { status: 409 });
  const claimed = [];
  try {
    try {
      for (const line of readyLines) {
        claimed.push(await transition(db, line, { processingState: "POSTING", attemptId, writeIntentAt: new Date(), writeMode: dispatchWriteMode(), writePayloads: line.proposedPayloads }, { actor: actorValue(actor), outcome: "POSTING", attemptId, apiCall: { endpoint: "/api/dispatch/record", payloads: line.proposedPayloads }, message: "ERP batch write intent persisted.", resolved: false }));
      }
    } catch (error) {
      for (const line of claimed) await transition(db, line, { processingState: "READY_TO_POST", attemptId: null, writePayloads: null }, { actor: actorValue(actor), outcome: "READY_TO_POST", message: "Batch claim failed before any ERP request; write intent released.", resolved: false });
      throw error;
    }
  async function settle(verification, response, error) {
    const results = [];
    for (const line of claimed) {
      const matches = (line.proposedPayloads || []).map((payload) => verification?.verified?.find((transaction) => transactionMatchesPayload(transaction, payload, verificationOptions))).filter(Boolean);
      const complete = matches.length === (line.proposedPayloads || []).length;
      const state = complete ? error ? "ALREADY_RECORDED" : "POSTED" : error?.status === 409 ? "REVIEW_REQUIRED" : "VERIFICATION_REQUIRED";
      const flags = state === "REVIEW_REQUIRED" ? [...(line.flags || []), { code: "write_409_unclassified", severity: "block", reason: DISPATCH_FLAG_REASONS.write_409_unclassified }] : line.flags || [];
      results.push(await transition(db, line, { processingState: state, flags, erpResponse: response || null, erpTransactions: matches, erpTransactionId: matches[0]?.id || null, verifiedAt: complete ? new Date() : null, lastTechnicalError: complete ? "" : String(error?.message || "ERP batch write could not be fully verified.").slice(0, 1000) }, { actor: actorValue(actor), outcome: state, attemptId, flags, apiResponse: response || { error: String(error?.message || "Unverified") }, transactionId: matches[0]?.id, message: complete ? "ERP batch line verified by natural key." : "ERP batch line is unverified; resend is blocked.", resolved: complete }));
    }
    return results;
  }
  try {
    const duplicate = await duplicateBeforeWrite(payloads, knownSiblingPayloads, verificationOptions);
    // Await settlement so the voucher lock covers all persisted outcomes.
    if (duplicate.duplicate) return await settle(duplicate.verification, duplicate, { message: "Existing ERP transactions" });
    if (duplicate.conflict) return await settle(duplicate.verification, duplicate, { status: 409, message: "ERP identifiers already exist without a complete line match." });
    const response = await recordDispatchPayloads(payloads, { idempotencyKey: attemptId });
    return await settle(await verifyDispatchPayloads(payloads, verificationOptions), response);
  } catch (error) {
    let verification = null;
    try { verification = await verifyDispatchPayloads(payloads, verificationOptions); } catch { /* ERP may still be unavailable */ }
    return await settle(verification, { status: error.status || 502, error: String(error.message || error) }, error);
  }
  } finally {
    await db.collection("dispatch_documents").updateOne({ companyKey, voucherGuid, "writeLock.attemptId": attemptId }, { $unset: { writeLock: "" } });
  }
}

export async function verifyDispatchLine(db, id, { actor } = {}) {
  let line = await lineRecord(db, id);
  if (!line) throw Object.assign(new Error("Dispatch line not found."), { status: 404 });
  if (!line.attemptId || !Array.isArray(line.writePayloads) || !line.writePayloads.length) throw Object.assign(new Error("This row has no ERP write attempt to verify."), { status: 409 });
  const verification = await verifyDispatchPayloads(line.writePayloads);
  if (!verification.complete) {
    return transition(db, line, {
      processingState: "VERIFICATION_REQUIRED",
      verificationMissing: verification.missing,
      lastVerificationAt: new Date(),
    }, { actor: actorValue(actor), outcome: "VERIFICATION_REQUIRED", attemptId: line.attemptId, apiResponse: verification, message: "ERP verification did not find the transaction. The row remains locked; no resend occurred.", resolved: false });
  }
  line = await transition(db, line, {
    processingState: "POSTED",
    erpTransactions: verification.verified,
    erpTransactionId: verification.verified[0]?.id || null,
    verifiedAt: new Date(),
    lastTechnicalError: "",
  }, { actor: actorValue(actor), outcome: "POSTED", attemptId: line.attemptId, apiResponse: verification, transactionId: verification.verified[0]?.id, message: "ERP transaction verified. No duplicate resend was made.", resolved: true });
  return line;
}

export async function saveDispatchOverride(db, id, { version, values = {}, quantitySplits = [], confirmQuantityException = false, note = "", processWithUpload = false }, actor) {
  let line = await lineRecord(db, id);
  if (!line) throw Object.assign(new Error("Dispatch line not found."), { status: 404 });
  if (!OPEN_STATES.has(line.processingState)) throw Object.assign(new Error("This row is locked and cannot accept a new override."), { status: 409 });
  if (Number(version) !== Number(line.version || 0)) throw Object.assign(new Error("This row changed in another session. Refresh before saving the override."), { status: 409 });
  if (!Object.keys(values).length && !quantitySplits.length && !confirmQuantityException) throw Object.assign(new Error("Enter a field correction, quantity split, or quantity confirmation before saving an override."), { status: 400 });
  if (confirmQuantityException) {
    if (!(line.flags || []).some((flag) => ["qty_exceeds_pending", "qty_exceeds_order"].includes(flag.code))) throw Object.assign(new Error("This row has no quantity exception to confirm."), { status: 400 });
    if (String(note).trim().length < 10) throw Object.assign(new Error("Explain the quantity exception in the review note (at least 10 characters)."), { status: 400 });
  }
  if (values.jobCardNo !== undefined) {
    const jobNo = String(values.jobCardNo).trim();
    if (!/^\d{1,10}$/.test(jobNo)) throw Object.assign(new Error("Enter a numeric job card number."), { status: 400 });
    const [cards, orders] = await Promise.all([findErpJobCards(jobNo), listDispatchOrders({ jobCardNo: jobNo })]);
    const confirmed = cards.some((card) => String(card.jobCardNumber ?? card.jobCardNo ?? "") === jobNo)
      || orders.some((order) => String(order.jobCardNo) === jobNo);
    if (!confirmed) throw Object.assign(new Error("The job card number was not confirmed by the live ERP."), { status: 409 });
  }
  const override = { values: { ...(line.overrides?.values || {}), ...values }, quantitySplits, confirmQuantityException, note: String(note || "").slice(0, 1000), by: actorValue(actor), at: new Date() };
  const nextVersion = Number(line.version || 0) + 1;
  const result = await db.collection("dispatch_lines").updateOne(
    { _id: line._id, version: Number(line.version || 0) === 0 ? { $in: [null, 0] } : Number(line.version), processingState: { $in: [...OPEN_STATES] } },
    { $set: { overrides: override, processingState: "UNPROCESSED", version: nextVersion, updatedAt: new Date() }, $push: { overrideHistory: override } },
  );
  if (!result.modifiedCount) throw Object.assign(new Error("This row changed in another session. Refresh before saving the override."), { status: 409 });
  line = { ...line, overrides: override, processingState: "UNPROCESSED", version: nextVersion };
  await appendDispatchAudit(db, line, { actor: actorValue(actor), outcome: "UNPROCESSED", message: "Human override saved separately from immutable source fields.", resolved: false });
  line = await evaluateDispatchLine(db, line._id, { actor, autoPost: false });
  if (processWithUpload && line.processingState === "READY_TO_POST") return postDispatchLine(db, line._id, { actor, expectedVersion: line.version });
  return line;
}

export async function rejectDispatchLine(db, id, { version, reason }, actor) {
  let line = await lineRecord(db, id);
  if (!line) throw Object.assign(new Error("Dispatch line not found."), { status: 404 });
  if (!OPEN_STATES.has(line.processingState) || line.attemptId) throw Object.assign(new Error("This row is locked and cannot be rejected."), { status: 409 });
  if (Number(version) !== Number(line.version || 0)) throw Object.assign(new Error("This row changed in another session. Refresh before rejecting it."), { status: 409 });
  line = await transition(db, line, { processingState: "REJECTED", rejection: { reason: String(reason || "").trim().slice(0, 1000), by: actorValue(actor), at: new Date() } }, { actor: actorValue(actor), outcome: "REJECTED", message: `Row rejected: ${String(reason || "No reason supplied").slice(0, 900)}`, resolved: true });
  return line;
}

export async function runDispatchMaintenance(db, { limit = 50, allowPost = true } = {}) {
    const open = await db.collection("dispatch_lines").find({ $or: [{ processingState: { $in: ["UNPROCESSED", "ERROR"] } }, { processingState: "REVIEW_REQUIRED", "flags.code": { $in: ["dn_referenced_never_written", "multi_chalan_dedup_gap"] } }, { processingState: "REVIEW_REQUIRED", "flags.code": { $in: ["missing_job_reference_on_invoice", "missing_dispatch_order"] }, suggestedMatch: { $exists: false } }], sourcePresent: true }).sort({ updatedAt: 1 }).limit(limit).project({ _id: 1 }).toArray();
  const verificationRows = await db.collection("dispatch_lines").find({ processingState: { $in: ["POSTING", "VERIFICATION_REQUIRED"] } }).sort({ updatedAt: 1 }).limit(limit).project({ _id: 1 }).toArray();
  const processed = await processDispatchLines(db, open.map((item) => item._id), { actor: { type: "maintenance" }, autoPost: false });
  const posted = [];
  if (allowPost && dispatchWritesEnabled()) {
    const ready = await db.collection("dispatch_lines").find({ processingState: "READY_TO_POST", sourcePresent: true, reportOnly: false, syncMode: "LIVE" }).sort({ updatedAt: 1 }).limit(limit).project({ companyKey: 1, voucherGuid: 1 }).toArray();
    for (const row of ready) {
      if (posted.some((item) => item.voucherGuid === row.voucherGuid && item.companyKey === row.companyKey)) continue;
      const siblings = await db.collection("dispatch_lines").find({ companyKey: row.companyKey, voucherGuid: row.voucherGuid, sourcePresent: true }).toArray();
      if (!siblings.some((item) => item.processingState === "READY_TO_POST")) continue;
      try {
        const results = await postDispatchVoucher(db, row.companyKey, row.voucherGuid, { actor: { type: "maintenance" } });
        posted.push({ companyKey: row.companyKey, voucherGuid: row.voucherGuid, states: results.map((item) => item.processingState) });
      } catch (error) { posted.push({ companyKey: row.companyKey, voucherGuid: row.voucherGuid, error: String(error.message || error) }); }
    }
  }
  const verified = [];
  for (const row of verificationRows) {
    try { verified.push({ id: String(row._id), state: (await verifyDispatchLine(db, row._id, { actor: { type: "maintenance" } })).processingState }); }
    catch (error) { verified.push({ id: String(row._id), state: "ERROR", error: String(error.message || error) }); }
  }
  return { processed, posted, verified };
}
