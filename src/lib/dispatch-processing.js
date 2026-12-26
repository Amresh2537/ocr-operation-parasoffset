import { nonJobContext, previewNonJob, postNonJob, verifyNonJob } from './dispatch-non-job-service.mjs';
import { deliveryContext, postDeliveryReconciliation, verifyDeliveryReconciliation } from './dispatch-delivery-service.mjs';
import { dispatchSourcePostingBlock } from './dispatch-review-summary.mjs';
import { challanReuseEvidence, savedDispatchPayloads } from './dispatch-challan-reuse.mjs';
import { dispatchDuplicateConflictMessage } from './dispatch-user-message.mjs';
import { manualDispatchContext, manualDispatchPlan, assertManualSummary } from './dispatch-manual-preflight';
import { resolveManualDispatchTarget } from './dispatch-manual-submit.mjs';
import { equalDispatchSnapshotNumber } from './dispatch-value-policy.mjs';
import { previousYearJobProof, fmsEntriesForDispatchSource } from './dispatch-fiscal-year.mjs';
import { readDispatchItemBalance } from './dispatch-erp-client';
import { inferLinkedInvoiceReferences, assertLinkedInvoiceReferencesCurrent } from './dispatch-linked-family';
import { verifyLinkedNotes } from './dispatch-linked-notes';
import { dispatchBuyerConfirmationOption } from './dispatch-buyer-confirmation.mjs';
import { listPostingRules, postingCapacity, withPostingOrderLocks, postingAllocationKey, fmsPostingCapacity } from './dispatch-posting-rules.mjs';
import { isLegacySheetDelivery } from './dispatch-effective-source.mjs';
import { postPairedInvoice, verifyPairedInvoice } from './dispatch-paired-posting.mjs';
import { previewDispatchAmendment, approveDispatchAmendment, verifyDispatchAmendment } from './dispatch-amendment-service';
import { applyDispatchLearning, assertDispatchLearningCurrent } from './dispatch-learning.mjs';
import { detailedDocumentLookup, reconcileDetailedDispatch } from './dispatch-detailed-reconciliation.mjs';
import { dispatchPostingStatus, dispatchSourceIssues } from './dispatch-posting-status.mjs';
import { dispatchProgressFrom } from './dispatch-progress.mjs';
import { conflictingVoucherNumber } from './dispatch-voucher-identity.mjs';
import { receivedAutomationAllowed } from './dispatch-automation-policy.mjs';
import { normalizeStoredDispatchLine } from './dispatch-source-refresh.mjs';
import { dispatchDocumentIdentity } from './dispatch-document-identity.mjs';
import { distinctDeliveryDocuments, sameDeliverySource } from './dispatch-delivery-identity.mjs';
import { sameChallanInvoiceDelivery } from './dispatch-linked-family.mjs';
import { planDeliveryReconciliation } from './dispatch-delivery-reconciliation.mjs';
import { applyStandingInstructions, listStandingInstructions } from './dispatch-standing-instructions.mjs';
import { withClientAliases, clientAliasEvidence } from './dispatch-client-aliases.mjs';
import { getClientAliases } from './dispatch-erp-client';
import { dispatchAiPostingAllowed } from './dispatch-ai-policy.mjs';
import { dispatchPostingProvenance, signedDispatchPayload } from './dispatch-payload-contract.mjs';
import { linkedDispatchConflicts } from './dispatch-linked-conflicts.mjs';
import { expandDispatchSources, storeDispatchSources } from './dispatch-source-compression.mjs';
import "server-only";
import { forceClosureDetails } from './dispatch-force-close.mjs';

import { randomUUID } from "node:crypto";
import { ObjectId } from "mongodb";
import { dispatchSourceReferences } from "../../bridge/dispatch-references.mjs";
import { appendDispatchAudit } from "./dispatch-audit";
import { DispatchApiError, checkDispatchDuplicate, dispatchWriteMode, dispatchWritesEnabled, getDispatchTransaction, getDispatchTransactionById, findErpJobCards, findFmsEntries, listDispatchTransactions, lookupCandidatesForLine, listDispatchOrders, recordDispatchPayloads, recordManualDispatchPayloads, verifyDispatchPayloads, patchDispatchTransaction, readDispatchTransactionDetails } from "./dispatch-erp-client";
import { DISPATCH_FLAG_REASONS, dispatchMatchSuggestion, evaluateDispatchRules, recordedDispatchForSource, fmsDispatchAllocation, matchingDispatchOrdersForFmsEntry, splitChallanNumbers, transactionMatchesPayload, transactionsCoveredByPayloads, allocateDispatchTransactions } from "./dispatch-rules.mjs";

const TERMINAL_STATES = new Set(["POSTED", "ALREADY_RECORDED", "FORCE_CLOSED", "REJECTED", "SOURCE_CANCELLED", "SOURCE_OPTIONAL", "SOURCE_REMOVED"]);
const OPEN_STATES = new Set(["UNPROCESSED", "REVIEW_REQUIRED", "READY_TO_POST", "ERROR"]);
function nonJobIo() {
  return { list: listDispatchTransactions, record: recordDispatchPayloads, verify: verifyDispatchPayloads,
    transition, conflicting: conflictingVoucherNumber, sourceBlock: dispatchSourcePostingBlock, writesEnabled: dispatchWritesEnabled };
}
function deliveryIo() {
  return { ...nonJobIo(), get: getDispatchTransactionById, patch: patchDispatchTransaction };
}


function objectId(value) {
  if (!ObjectId.isValid(String(value || ""))) throw Object.assign(new Error("Invalid dispatch line ID."), { status: 400 });
  return new ObjectId(String(value));
}

function actorValue(actor) {
  if (!actor) return { type: "system" };
  return { type: actor.type || "user", userId: actor.userId ? String(actor.userId) : undefined, phone: actor.phone ? String(actor.phone) : undefined, ...(actor.displayName ? { displayName: String(actor.displayName).slice(0, 150) } : {}), ...(actor.runId ? { runId: String(actor.runId) } : {}), ...(actor.reviewId ? { reviewId: String(actor.reviewId) } : {}) };
}

function effectiveSource(line) {
  return dispatchSourceReferences(normalizeStoredDispatchLine(line));
}

function assertPrintedDeliveryReferences(line, source = effectiveSource(line)) {
  if (/delivery|^dn$/i.test(line.voucherTypeName || '')) return;
  const original = effectiveSource({ ...line, overrides: undefined, linkedInvoiceMatch: undefined });
  if (String(original.linkedDnNos || line.linkedInvoiceMatch?.inferredDnNo || '').trim() && !String(source.linkedDnNos || '').trim())
    throw Object.assign(Error('The original invoice references delivery notes. Correct those references; clearing them cannot create a new physical dispatch.'), { status: 409, code: 'LINKED_DN_REFERENCES_CLEARED' });
}

function dateDistance(left, right) {
  const a = new Date(`${left}T00:00:00Z`).getTime();
  const b = new Date(`${right}T00:00:00Z`).getTime();
  return Number.isFinite(a) && Number.isFinite(b) ? Math.round(Math.abs(a - b) / 86_400_000) : null;
}

async function localConflictsForLine(db, line, source) {
  const conflicts = [];
  const linkedPair = other => {
    other = effectiveSource(other);
    const currentDn = /delivery|^dn$/i.test(source.voucherTypeName || '');
    const otherDn = /delivery|^dn$/i.test(other.voucherTypeName || '');
    if (currentDn === otherDn) return false;
    const dn = currentDn ? source : other;
    const invoice = currentDn ? other : source;
    return sameChallanInvoiceDelivery(invoice, dn) || String(invoice.linkedDnNos || '').split(/[\s,]+/).includes(dn.voucherNumber)
      && invoice.voucherDate >= dn.voucherDate;
  };
  if (source.serialReference && (source.jobCardNo || source.jobReference) && source.quantity != null) {
    const reusedRows = await db.collection("dispatch_lines").find({
      _id: { $ne: line._id },
      companyKey: line.companyKey,
      $and: [
        { $or: [{ serialReference: source.serialReference }, { 'overrides.values.serialReference': source.serialReference }] },
        { $or: [{ jobReference: String(source.jobCardNo || source.jobReference) }, { 'overrides.values.jobCardNo': String(source.jobCardNo || source.jobReference) }] },
      ],
      quantity: source.quantity,
      voucherGuid: { $ne: line.voucherGuid },
      processingState: { $nin: ["FORCE_CLOSED", "REJECTED", "SOURCE_CANCELLED", "SOURCE_OPTIONAL", "SOURCE_REMOVED"] },
    }, { projection: { _id: 1, companyKey: 1, partyName: 1, quantity: 1, unit: 1, rate: 1, quantityRole: 1, voucherNumber: 1, voucherTypeName: 1, voucherDate: 1, description: 1, itemName: 1, source: 1, sourceFingerprint: 1, linkedInvoiceMatch: 1, linkedDnNos: 1, serialReference: 1, jobReference: 1, challanNo: 1, dispatchDocumentNumber: 1, invoiceContext: 1, 'overrides.values': 1 } }).limit(101).toArray();
    const reused = reusedRows.find(other => {
      const effective = effectiveSource(other);
      return String(effective.serialReference) === String(source.serialReference)
        && String(effective.jobCardNo || effective.jobReference) === String(source.jobCardNo || source.jobReference)
        && !linkedPair(other) && !sameDeliverySource(source, effective) && !distinctDeliveryDocuments(source, effective);
    }) || (reusedRows.length === 101 ? reusedRows[0] : null);
    if (reused) {
      conflicts.push({ kind: "SNO_REUSE", lineId: reused._id, voucherNumber: reused.voucherNumber });
      if (String(line.voucherTypeName || "").toLowerCase().includes("delivery")) conflicts.push({ kind: "ITEM_DIFFERENT_DN", lineId: reused._id, voucherNumber: reused.voucherNumber });
    }
  }
  if (source.challanNo) {
    const sameChallan = await db.collection("dispatch_lines").find({
      _id: { $ne: line._id }, companyKey: line.companyKey, voucherGuid: { $ne: line.voucherGuid },
      $or: [{ challanNo: source.challanNo }, { 'overrides.values.challanNo': source.challanNo }, { dispatchDocumentNumber: source.challanNo }, { 'invoiceContext.dispatchDocumentNumber': source.challanNo }],
    }, { projection: { companyKey: 1, partyName: 1, quantity: 1, unit: 1, rate: 1, quantityRole: 1, serialReference: 1, jobReference: 1, voucherDate: 1, voucherNumber: 1, voucherTypeName: 1, description: 1, itemName: 1, source: 1, sourceFingerprint: 1, linkedInvoiceMatch: 1, linkedDnNos: 1, challanNo: 1, dispatchDocumentNumber: 1, invoiceContext: 1, 'overrides.values': 1 } }).limit(10).toArray();
    for (const item of sameChallan) {
      if (String(effectiveSource(item).challanNo) !== String(source.challanNo)) continue;
      if (linkedPair(item)) continue;
      const distance = dateDistance(source.voucherDate, item.voucherDate);
      if (distance === 1) conflicts.push({ kind: "CHALLAN_DATE_SOFT", voucherNumber: item.voucherNumber });
      if (distance != null && distance > 1) conflicts.push({ kind: "CHALLAN_DATE_HARD", voucherNumber: item.voucherNumber });
    }
  }
  return conflicts;
}

async function linkedDnConflicts(db, line, source) {
  return linkedDispatchConflicts(db, line, source, { listTransactions: listDispatchTransactions, getTransaction: getDispatchTransaction });
}

async function lineRecord(db, id) {
  let line = expandDispatchSources(await db.collection("dispatch_lines").findOne({ _id: objectId(id) }));
  if (line?.processingState === 'SOURCE_OPTIONAL' && isLegacySheetDelivery(line) && line.sourcePresent !== false && !line.attemptId && !line.erpTransactionId) {
    const changed = await db.collection('dispatch_lines').updateOne({ _id: line._id, version: line.version, processingState: 'SOURCE_OPTIONAL' },
      { $set: { processingState: 'UNPROCESSED', legacyDeliveryRecoveredAt: new Date() } });
    if (changed.modifiedCount) line = { ...line, processingState: 'UNPROCESSED' };
    if (changed.modifiedCount) await db.collection('dispatch_documents').updateOne({ companyKey: line.companyKey, voucherGuid: line.voucherGuid, documentState: 'SOURCE_OPTIONAL' },
      { $set: { documentState: 'RECEIVED', legacyDeliveryRecoveredAt: new Date() } });
  }
  return line;
}

async function transition(db, line, set, audit) {
  const version = Number(line.version || 0);
  const next = { ...line, ...set, version: version + 1, updatedAt: new Date() };
  set = { ...set, postingStatus: { ...dispatchPostingStatus(next), checkedAt: next.updatedAt, sourceVersion: next.version } };
  next.postingStatus = set.postingStatus;
  const result = await db.collection("dispatch_lines").updateOne(
    { _id: line._id, version: version === 0 ? { $in: [null, 0] } : version },
    { $set: storeDispatchSources({ ...set, version: version + 1, updatedAt: next.updatedAt }) },
  );
  if (!result.modifiedCount) throw Object.assign(new Error("This dispatch row changed in another session. Refresh and review the latest state."), { status: 409 });
  if (audit) await appendDispatchAudit(db, next, audit);
  return next;
}

function integrationFlag(error) {
  return [{ code: "integration_not_configured", severity: "technical", reason: String(error.message || DISPATCH_FLAG_REASONS.integration_not_configured).slice(0, 1000) }];
}

export async function evaluateDispatchLine(db, id, { actor, autoPost = false, linkedDnQuantityVerified = false, strictDocument = false, verifiedLinkedDnPayloads = [] } = {}) {
  const line = await lineRecord(db, id);
  if (!line) throw Object.assign(Error('Dispatch line not found.'), { status: 404 });
  if (TERMINAL_STATES.has(line.processingState)) return line;
  return withClientAliases(line.partyName, getClientAliases, () => evaluateDispatchLineWithAliases(db, id,
    { actor, autoPost, linkedDnQuantityVerified, strictDocument, verifiedLinkedDnPayloads }));
}

async function evaluateDispatchLineWithAliases(db, id, { actor, autoPost, linkedDnQuantityVerified, strictDocument, verifiedLinkedDnPayloads }) {
  let line = await lineRecord(db, id);
  if (!line) throw Object.assign(new Error("Dispatch line not found."), { status: 404 });
  if (TERMINAL_STATES.has(line.processingState)) return line;
  line = await inferLinkedInvoiceReferences(db, line, actorValue(actor));
  if (line.reviewHold && !line.attemptId && !dispatchSourceIssues(line).length) {
    const released = await db.collection('dispatch_lines').updateOne({ _id: line._id,
      version: line.version === undefined ? { $exists: false } : line.version,
      $or: [{ attemptId: { $exists: false } }, { attemptId: null }] },
      { $unset: { reviewHold: '' }, $set: { retiredSourceReview: { hold: line.reviewHold, at: new Date(), reason: 'Original-document ERP reconciliation replaces manual source approval.' } }, $inc: { version: 1 } });
    if (!released.modifiedCount) throw Object.assign(Error('This dispatch row changed in another session. Refresh and recheck.'), { status: 409 });
    line = { ...line, reviewHold: undefined, version: Number(line.version || 0) + 1 };
  }
  // A source approval hold prevents writes, not read-only matching. Otherwise
  // Save & recheck returns UNPROCESSED forever without checking the corrections.
  if (['charge_only', 'accounting_only'].includes(line.quantityRole)) return line;
  if (!OPEN_STATES.has(line.processingState) && line.processingState !== "VERIFICATION_REQUIRED") return line;
  if (line.processingState === "VERIFICATION_REQUIRED") return line;
  const source = effectiveSource(line);
  const recoveredSource = effectiveSource({ ...line, overrides: undefined, linkedInvoiceMatch: undefined });
  const recoveredFields = Object.fromEntries(['jobReference', 'serialReference', 'challanNo', 'linkedDnNos']
    .filter(field => (!String(line[field] || '').trim() || (field === 'serialReference' && line[field] === '-')) && recoveredSource[field])
    .map(field => [field, recoveredSource[field]]));
  for (const field of ['description', 'poNumber']) {
    if (recoveredSource[field] && recoveredSource[field] !== line[field]) recoveredFields[field] = recoveredSource[field];
  }
  if (recoveredSource.source !== line.source) recoveredFields.source = recoveredSource.source;
  try {
    assertPrintedDeliveryReferences(line, source);
    const delivery = await deliveryContext(db, line, actorValue(actor), deliveryIo());
    if (delivery) {
      const { plan, summary } = delivery;
      const updated = await transition(db, line, { processingState: plan.outcome, flags: plan.issues,
        proposedPayloads: [], ruleResult: 'same_physical_delivery', deliveryReconciliation: { mode: plan.mode, evidence: plan.evidence },
        manualSaveSummary: summary, evaluatedAt: new Date(), lastTechnicalError: '',
        ...(plan.outcome === 'ALREADY_RECORDED' ? { erpTransactionId: plan.physical.id, existingDispatch: plan.physical,
          erpTransactions: plan.evidence, verifiedAt: new Date() } : {}),
      }, { actor: actorValue(actor), outcome: plan.outcome, message: 'Matched the existing physical delivery across document keys; no additional quantity.', resolved: plan.outcome === 'ALREADY_RECORDED' });
      if (autoPost && plan.outcome === 'READY_TO_POST' && !updated.reportOnly && updated.syncMode === 'LIVE')
        return postDispatchLine(db, updated._id, { actor, expectedVersion: updated.version });
      return updated;
    }
    if (await conflictingVoucherNumber(db, line)) return transition(db, line, { processingState: 'REVIEW_REQUIRED', flags: [{ code: 'voucher_number_reused', severity: 'block', reason: 'This voucher number already exists under another Tally identity in the same company, voucher type and financial year. Reconcile the original entry before posting.' }] },
      { actor: actorValue(actor), outcome: 'REVIEW_REQUIRED', message: 'Repeated voucher number held; no ERP write was sent.', resolved: false });
    const nonJob = await nonJobContext(db, line, nonJobIo());
    if (nonJob) {
      const result = nonJob.plan;
      const updated = await transition(db, line, { processingState: result.outcome, ruleResult: result.ruleResult,
        deliveryReconciliation: null,
        flags: result.flags, proposedPayloads: result.payloads, nonJobPolicy: result.policy,
        appliedStandingInstructions: result.policy.rules, evaluatedAt: new Date(), lastTechnicalError: '',
        ...(result.existingTransaction ? { erpTransactionId: result.existingTransaction.id, existingDispatch: result.existingTransaction,
          erpTransactions: [result.existingTransaction], verifiedAt: new Date() } : {}),
      }, { actor: actorValue(actor), outcome: result.outcome, message: 'Executed the exact client/item non-job rule; no production JOB/S.No or order quota used.', resolved: result.duplicate });
      if (autoPost && updated.processingState === 'READY_TO_POST' && !updated.reportOnly && updated.syncMode === 'LIVE')
        return postDispatchLine(db, updated._id, { actor, expectedVersion: updated.version });
      return updated;
    }
    let existingDocumentCandidates = [];
    const documentLookup = detailedDocumentLookup(source);
    if (documentLookup) {
      const [documentTransactions, siblings] = await Promise.all([
        listDispatchTransactions(documentLookup),
        db.collection('dispatch_lines').find({ companyKey: line.companyKey, voucherGuid: line.voucherGuid,
          sourcePresent: true, _id: { $ne: line._id }, quantityRole: 'physical_item' }).toArray(),
      ]);
      const recorded = reconcileDetailedDispatch(source, documentTransactions, siblings.map(effectiveSource));
      existingDocumentCandidates = documentTransactions.filter(tx =>
        tx.invoiceNo === source.invoiceContext?.invoiceNumber && tx.dnNo === source.invoiceContext?.challanNumbers?.[0])
        .slice(0, 20).map(tx => Object.fromEntries(['id', 'invoiceNo', 'dnNo', 'jobCardNo', 'itemName', 'dispatchQty', 'challanNo', 'dispatchDate'].map(key => [key, tx[key]])));
      if (recorded) {
        const flags = [{ code: 'source_dn_is_not_erp_challan', severity: 'visibility',
          reason: `Source DN ${recorded.dnNo} is already recorded under ERP challan ${recorded.challanNo}; no resend.` }];
        if (source.serialReference && !recorded.serialNumber && !recorded.serialReference) flags.push({
          code: 'existing_erp_serial_unavailable', severity: 'visibility',
          reason: 'ERP transaction does not store S.No. Existing invoice, DN, JOB, product codes, party and quantity match; printed S.No is retained without alteration.',
        });
        const delivery = /delivery|^dn$/i.test(source.voucherTypeName || '');
        if (!delivery && String(recorded.dispatchDate).slice(0, 10) !== source.voucherDate) flags.push({
          code: 'invoice_after_recorded_delivery', severity: 'visibility',
          reason: `ERP delivery date ${String(recorded.dispatchDate).slice(0, 10)} precedes invoice date ${source.voucherDate}; the exact invoice and DN are already recorded.`,
        });
        const payloads = delivery ? [{ ...recorded, challanNo: recorded.challanNo, dnNo: recorded.dnNo,
          invoiceNo: '', dispatchType: 'Delivery Note', dispatchQty: String(recorded.dispatchQty) }] : [];
        return transition(db, line, { processingState: 'ALREADY_RECORDED',
          ruleResult: 'existing_detailed_invoice_dn_product_quantity', flags,
          erpTransactionId: recorded.id, erpTransactions: [recorded], existingDispatch: recorded,
          proposedPayloads: payloads, evaluatedAt: new Date(), verifiedAt: new Date(), lastTechnicalError: '',
        }, { actor: actorValue(actor), outcome: 'ALREADY_RECORDED', flags, transactionId: recorded.id,
          message: 'Fresh ERP document lookup verified existing detailed source; no ERP write sent.', resolved: true });
      }
    }
    const identity = dispatchDocumentIdentity(source);
    // A fallback invoice number is not evidence of the ERP's physical challan.
    // Recover existing invoice history before trying that fallback key.
    const invoiceFirst = identity.invoiceNo && !identity.explicitTransactionKey;
    let transactions = invoiceFirst ? await listDispatchTransactions({ invoiceNo: identity.invoiceNo }) : [];
    if (!transactions.length && identity.transactionKey) transactions = await listDispatchTransactions({ challanNo: identity.transactionKey });
    if (identity.transactionKey && !transactions.length) {
      const single = await getDispatchTransaction(identity.transactionKey);
      if (single) transactions = [single];
    }
    if (identity.invoiceNo && !invoiceFirst && !recordedDispatchForSource(source, transactions, { recoverMissingChallan: true })) {
      const invoiceTransactions = await listDispatchTransactions({ invoiceNo: identity.invoiceNo });
      transactions = [...new Map([...transactions, ...invoiceTransactions].map(tx => [tx.id == null ? JSON.stringify(tx) : String(tx.id), tx])).values()];
    }
    if (!transactions.length && identity.delivery && identity.dnNo && (source.jobReference || source.partyName)) {
      transactions = (await listDispatchTransactions(source.jobReference ? { jobCardNo: source.jobReference } : { partyName: source.partyName }))
        .filter(tx => String(tx.dnNo || '').trim() === identity.dnNo);
    }
    if (linkedDnQuantityVerified && source.linkedDnNos && source.voucherNumber) {
      const invoiceTransactions = await listDispatchTransactions({ invoiceNo: source.voucherNumber });
      transactions = [...new Map([...transactions, ...invoiceTransactions].map(tx => [tx.id, tx])).values()];
    }
    let siblingSources = null;
    if (/delivery|^dn$/i.test(source.voucherTypeName || '') && transactions.length) {
      const siblings = await db.collection('dispatch_lines').find({ companyKey: line.companyKey, voucherGuid: line.voucherGuid,
        sourcePresent: true, _id: { $ne: line._id }, quantity: source.quantity,
        processingState: { $nin: ['SOURCE_REMOVED', 'SOURCE_CANCELLED', 'SOURCE_OPTIONAL', 'FORCE_CLOSED', 'REJECTED'] },
      }).toArray();
      siblingSources = siblings.map(effectiveSource);
    }
    let evaluation = evaluateDispatchRules({ source, transactions, overrides: line.overrides || {}, strictDocument, siblingSources });
    let orders = [], jobCards = [], jobEntries = [];
    let learning = { applied: [], conflict: false, reviewRequired: false };
    if (!evaluation.duplicate) {
      learning = await applyDispatchLearning(db, source);
      const matchingSource = learning.source;
      const [lookup, localConflicts, dnResult] = await Promise.all([
        lookupCandidatesForLine(matchingSource), localConflictsForLine(db, line, source), linkedDnConflicts(db, line, source),
      ]);
      ({ orders, jobCards, jobEntries } = lookup);
      const challans = splitChallanNumbers(source.challanNo);
      if (challans.length > 1 && !transactions.length && !linkedDnQuantityVerified) {
        const individual = await Promise.all(challans.map(challanNo => listDispatchTransactions({ challanNo })));
        if (individual.some(rows => rows.length)) localConflicts.push({ kind: 'MULTI_CHALLAN_PARTIAL' });
      }
      const sourceForRules = dnResult.linkedChallans.length && !linkedDnQuantityVerified ? { ...matchingSource, linkedDnNos: dnResult.linkedChallans.join(', ') } : matchingSource;
      const dnConflicts = linkedDnQuantityVerified ? [] : dnResult.conflicts;
      evaluation = evaluateDispatchRules({ source: sourceForRules, orders, jobEntries, transactions, localConflicts: [...localConflicts, ...dnConflicts], overrides: line.overrides || {}, missingJobInvoiceMode: process.env.DISPATCH_MISSING_JOB_INVOICE_MODE || 'automatic', linkedDnQuantityVerified, strictDocument, siblingSources,
        postingRules: await listPostingRules(db, { companyKey: line.companyKey }) });
      if (learning.applied.length) {
        const held = learning.conflict || learning.reviewRequired;
        evaluation.flags.push({ code: learning.conflict ? 'learned_rule_conflict' : held ? 'learned_rule_review' : 'learned_rule_applied', severity: held ? 'block' : 'visibility',
          reason: learning.conflict ? 'Customer learning rules disagree. Assign this job manually or disable the conflicting rule.'
            : held ? 'A customer learning rule suggests this match. Confirm the JC and ERP order before posting.'
              : 'Customer learning applied; current ERP order, quantity and duplicate checks still apply.' });
        if (held) { evaluation.outcome = 'REVIEW_REQUIRED'; evaluation.automaticMatch = null; }
      }
      // Only the uniquely matched job needs an FMS read. Do not download a
      // fiscal year or query every client job to suggest a missing S.No.
      if (!source.jobReference && !source.jobCardNo && !source.serialReference && !jobEntries.length && evaluation.matchedOrders.length === 1) {
        try { jobEntries = await findFmsEntries({ jobNo: evaluation.matchedOrders[0].jobCardNo }); }
        catch { /* Order suggestions still work if optional FMS enrichment fails. */ }
      }
    }
    if (evaluation.identityConflict) existingDocumentCandidates = [Object.fromEntries(
      ['id', 'invoiceNo', 'dnNo', 'jobCardNo', 'itemName', 'dispatchQty', 'challanNo', 'dispatchDate', 'partyName']
        .map(field => [field, evaluation.identityConflict.transaction[field]]))];
    const suggestedMatch = dispatchMatchSuggestion(source, evaluation.matchedOrders, jobEntries);
    const sourceBlock = dispatchSourcePostingBlock(line);
    if (evaluation.outcome === 'READY_TO_POST' && sourceBlock) {
      evaluation.outcome = 'REVIEW_REQUIRED';
      evaluation.flags.push({ code: 'source_details_unresolved', severity: 'block', reason: sourceBlock });
    }
    let duplicateCheck = null;
    if (evaluation.payloads.length && evaluation.outcome !== 'ALREADY_RECORDED') {
      const first = evaluation.payloads[0];
      duplicateCheck = await checkDispatchDuplicate({
        challanNo: first.challanNo,
        invoiceNo: first.invoiceNo || undefined,
        dnNo: first.dnNo || undefined,
      });
      const coarseDuplicate = duplicateCheck && (duplicateCheck.challanExists || duplicateCheck.invoiceExists || duplicateCheck.dnExists);
      if (coarseDuplicate && evaluation.outcome !== "ALREADY_RECORDED") {
        const siblings = await db.collection("dispatch_lines").find({ companyKey: line.companyKey, voucherGuid: line.voucherGuid, _id: { $ne: line._id }, processingState: { $in: ["POSTED", "ALREADY_RECORDED"] } }, { projection: { proposedPayloads: 1, writePayloads: 1 } }).toArray();
        const knownPayloads = [...siblings.flatMap(savedDispatchPayloads), ...(strictDocument && linkedDnQuantityVerified ? verifiedLinkedDnPayloads : [])];
        const reuse = challanReuseEvidence(first, transactions, knownPayloads);
        if (reuse.warning) evaluation.flags.push(reuse.warning);
        const knownSiblingTransactions = transactions.length > 0 && (reuse.remaining.length === 0 || (strictDocument
          ? reuse.remaining.every(transaction => knownPayloads.some(payload => transactionMatchesPayload(transaction, payload, { strictDocument: true })))
          : transactionsCoveredByPayloads(reuse.remaining, knownPayloads)));
        if (!knownSiblingTransactions) {
          evaluation.flags.push({ code: "multi_chalan_dedup_gap", severity: "block", reason: dispatchDuplicateConflictMessage(source, transactions) });
          evaluation.outcome = "REVIEW_REQUIRED";
        }
      }
    }
    if (!evaluation.duplicate) {
      const policy = applyStandingInstructions(source, evaluation.payloads, await listStandingInstructions(db, { companyKey: line.companyKey }));
      evaluation.payloads = policy.payloads;
      evaluation.flags.push(...policy.flags);
      evaluation.appliedStandingInstructions = policy.applied;
      if (policy.flags.length) { evaluation.outcome = 'REVIEW_REQUIRED'; evaluation.automaticMatch = null; }
    }
    const now = new Date();
    const aliasEvidence = clientAliasEvidence();
    if (aliasEvidence?.status === 'unavailable') evaluation.flags.push({ code: 'client_alias_lookup_unavailable', severity: 'visibility',
      reason: 'ERP client aliases could not be verified. Exact buyer matching remains required; check the aliases API connection.' });
    const verifiedFms = fmsDispatchAllocation(source, jobEntries, []);
    const evaluationChanged = !line.evaluatedAt || line.processingState !== evaluation.outcome
      || line.ruleResult !== evaluation.ruleResult || Boolean(line.lastTechnicalError)
      || Object.keys(recoveredFields).length > 0
      || JSON.stringify(line.flags || []) !== JSON.stringify(evaluation.flags)
      || JSON.stringify(line.appliedLearningRules || []) !== JSON.stringify(learning.applied)
      || JSON.stringify(line.proposedPayloads || []) !== JSON.stringify(evaluation.payloads);
    line = await transition(db, line, {
      existingDocumentCandidates,
      appliedLearningRules: learning.applied,
      clientAliasEvidence: aliasEvidence,
      appliedStandingInstructions: evaluation.appliedStandingInstructions || [],
      postingRuleAudit: evaluation.postingRuleAudit || [],
      serialAllocation: evaluation.serialAllocation || null,
      erpOrderEvidence: { at: now, jobReference: source.jobReference || '',
        fmsItem: verifiedFms ? { ...verifiedFms._fmsAllocation, orderQty: verifiedFms.orderQty } : null,
        orders: orders.filter(order => Number(order.jobCardNo) === Number(source.jobReference)).slice(0, 10)
        .map(order => Object.fromEntries(['id', 'itemName', 'jobCardNo', 'partyName', 'pendingQty', 'orderQty'].map(key => [key, order[key]]))) },
      ...recoveredFields,
      processingState: evaluation.outcome,
      deliveryReconciliation: null,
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
    }, evaluationChanged || actor?.type === 'user' ? {
      actor: actorValue(actor),
      outcome: evaluation.outcome,
      ruleResult: evaluation.ruleResult,
      flags: evaluation.flags,
      message: `Deterministic dispatch evaluation completed with ${evaluation.ruleResult}.`,
      resolved: evaluation.outcome === "ALREADY_RECORDED",
      apiResponse: evaluation.existingTransaction ? { existingDispatch: evaluation.existingTransaction } : null,
    } : undefined);
    if (evaluation.outcome === "READY_TO_POST" && autoPost && !line.reportOnly && line.syncMode === "LIVE" && dispatchWritesEnabled()) {
      return postDispatchLine(db, line._id, { actor: actor || { type: "system" }, expectedVersion: line.version });
    }
    return line;
  } catch (error) {
    if (error?.status === 409 && /changed in another session/i.test(error.message)) throw error;
    if (error.code === 'LINKED_DN_REFERENCES_CLEARED') return transition(db, line, {
      processingState: 'REVIEW_REQUIRED', proposedPayloads: [], automaticMatch: null, evaluatedAt: new Date(), lastTechnicalError: '',
      flags: [{ code: 'linked_dn_references_cleared', severity: 'block', reason: error.message }],
    }, { actor: actorValue(actor), outcome: 'REVIEW_REQUIRED', message: error.message, resolved: false });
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
  // A batch is indivisible at this boundary. Even if the coarse duplicate
  // endpoint is unavailable, direct evidence of a partial write forbids replay.
  if (verification.verified.length) return { duplicate: false, conflict: true, verification };
  for (const payload of payloads) {
    const coarse = await checkDispatchDuplicate({ challanNo: payload.challanNo, invoiceNo: payload.invoiceNo || undefined, dnNo: payload.dnNo || undefined });
    if (coarse && (coarse.challanExists || coarse.invoiceExists || coarse.dnExists)) {
      let existing = await listDispatchTransactions({ challanNo: payload.challanNo });
      if (!existing.length) {
        const single = await getDispatchTransaction(payload.challanNo);
        if (single) existing = [single];
      }
      if (!existing.length && options.strictDocument && payload.dispatchType === 'Only for Invoice' && payload.invoiceNo && knownSiblingPayloads.length) {
        existing = await listDispatchTransactions({ invoiceNo: payload.invoiceNo });
      }
      const reuse = challanReuseEvidence(payload, existing, knownSiblingPayloads);
      const accountedFor = existing.length > 0 && (reuse.remaining.length === 0 || (options.strictDocument
        ? reuse.remaining.every(transaction => [...payloads, ...knownSiblingPayloads].some(payload => transactionMatchesPayload(transaction, payload, options)))
        : transactionsCoveredByPayloads(reuse.remaining, [...payloads, ...knownSiblingPayloads])));
      if (!accountedFor || verification.verified.length) return { duplicate: false, conflict: true, verification, coarse };
    }
  }
  return { duplicate: false, conflict: false, verification };
}

export async function previewManualDispatchLine(db, id, { version, corrections = {} } = {}, actor) {
  if (actor?.type !== 'user' || !actor.userId) throw Object.assign(Error('Sign in to review this entry.'), { status: 401 });
  const line = await lineRecord(db, id);
  if (!line || Number(line.version || 0) !== Number(version)) throw Object.assign(Error('Entry changed. Refresh before reviewing its quantity summary.'), { status: 409 });
  if (!OPEN_STATES.has(line.processingState) || line.attemptId && line.manualSubmission?.status !== 'REJECTED' || line.erpTransactionId)
    throw Object.assign(Error('This entry is already saved or awaiting verification. Check its existing ERP result.'), { status: 409 });
  const delivery = await deliveryContext(db, line, actorValue(actor), deliveryIo(), corrections);
  if (delivery) return delivery.summary;
  const nonJob = await previewNonJob(db, line, actor, nonJobIo(), corrections);
  if (nonJob) return nonJob;
  const context = await manualDispatchContext(db, line, corrections, actorValue(actor), dispatchPostingProvenance(line, actor, 'preview', new Date(0)));
  assertPrintedDeliveryReferences(line, context.source);
  const plan = await manualDispatchPlan(db, line, context, actor);
  return { ...plan.summary, version: Number(line.version || 0), token: plan.token };
}

function sameManualSnapshotField(key, saved, expected) {
  return ['dispatchQty', 'effectiveQty', 'rate', 'jobValue'].includes(key)
    ? equalDispatchSnapshotNumber(key, saved?.[key], expected?.[key])
    : String(saved?.[key] ?? '') === String(expected?.[key] ?? '');
}

async function manualDeliveryLinksVerified(proof) {
  if (!proof?.deliveries?.length) return true;
  for (const expected of proof.deliveries) {
    const saved = await getDispatchTransactionById(expected.id);
    if (!saved || saved.invoiceNo !== proof.invoiceNo
      || ['id', 'dnNo', 'challanNo', 'jobCardNo', 'jobCardId', 'dispatchOrderId', 'itemName', 'partyName', 'dispatchType', 'rate', 'jobValue'].some(key => !sameManualSnapshotField(key, saved, expected))
      || Number(saved.dispatchQty) !== Number(expected.dispatchQty) || Number(saved.effectiveQty) !== Number(expected.effectiveQty)) return false;
  }
  return true;
}

export async function submitManualDispatchLine(db, id, { version, corrections = {}, summaryToken } = {}, actor) {
  if (actor?.type !== 'user' || !actor.userId) throw Object.assign(Error('Sign in to submit this item manually.'), { status: 403 });
  let line = await lineRecord(db, id);
  if (!line) throw Object.assign(Error('Dispatch line not found.'), { status: 404 });
  if (line.processingState === 'FORCE_CLOSED') throw Object.assign(Error('This entry was force closed. See its closure remarks.'), { status: 409 });
  if (Number(line.version || 0) !== Number(version)) throw Object.assign(Error('This row changed. Refresh its values before submitting.'), { status: 409 });
  if (['POSTED', 'ALREADY_RECORDED'].includes(line.processingState)) return line;
  if (line.deliveryWrite) return verifyDeliveryReconciliation(db, line, actorValue(actor), deliveryIo());
  if (line.attemptId && ['POSTING', 'VERIFICATION_REQUIRED'].includes(line.processingState)) return verifyDispatchLine(db, id, { actor });
  // The posting service detects applicability before taking locks or writing.
  // Let it do that once; it still rebuilds the plan under the allocation lock.
  const deliveryResult = await postDeliveryReconciliation(db, line, actorValue(actor), { manualPost: true, summaryToken, corrections }, deliveryIo());
  if (deliveryResult) return deliveryResult;
  if (await nonJobContext(db, line, nonJobIo(), corrections)) {
    if (['POSTING', 'VERIFICATION_REQUIRED'].includes(line.processingState)) return verifyNonJob(db, line, actorValue(actor), nonJobIo());
    return postNonJob(db, line, actorValue(actor), { manualPost: true, summaryToken, corrections }, nonJobIo());
  }
  const corrected = effectiveSource({ ...line, overrides: { ...line.overrides, values: { ...line.overrides?.values, ...corrections.values } } });
  assertPrintedDeliveryReferences(line, corrected);
  if (line.erpTransactionId || line.attemptId && line.manualSubmission?.status !== 'REJECTED') {
    if (['POSTING', 'VERIFICATION_REQUIRED'].includes(line.processingState)) return verifyDispatchLine(db, id, { actor });
    return line; // A saved request is never blindly sent a second time.
  }
  const attemptId = randomUUID();
  const locked = await db.collection('dispatch_documents').findOneAndUpdate({ companyKey: line.companyKey, voucherGuid: line.voucherGuid,
    $or: [{ writeLock: { $exists: false } }, { 'writeLock.expiresAt': { $lt: new Date() } }] },
    { $set: { writeLock: { attemptId, expiresAt: new Date(Date.now() + 5 * 60_000) } } }, { returnDocument: 'after' });
  if (!locked) throw Object.assign(Error('This voucher is being submitted. Wait for its existing request.'), { status: 409 });
  try {
    const note = String(corrections.note || '').trim() || 'Reviewer approved business exceptions; live ERP JOB/S.No identity is required.';
    const provenance = dispatchPostingProvenance(line, actor, attemptId);
    const context = await manualDispatchContext(db, line, corrections, actorValue(actor), provenance);
    const { overrides, source, target } = context;
    const payloadsForLocks = context.payloads;
    const lockPayloads = payloadsForLocks.map(payload => ({ ...payload, dispatchType: 'Invoice', _fmsAllocation: {
      id: Number(target.id), jobNo: Number(target.jobNo), jobCardId: target.jobCardId,
      serialNumber: target.serialNumber, itemName: target.itemName,
      legacyPreviousYear: Boolean(overrides.previousYearJob),
    } }));
    return await withPostingOrderLocks(db, line.companyKey, lockPayloads, async () => {
      const fresh = await manualDispatchContext(db, line, corrections, actorValue(actor), provenance);
      if (Number(fresh.target.id) !== Number(target.id) || Number(fresh.target.jobCardId) !== Number(target.jobCardId)
        || JSON.stringify(fresh.payloads.map(payload => payload.dispatchOrderId || null)) !== JSON.stringify(context.payloads.map(payload => payload.dispatchOrderId || null)))
        throw Object.assign(Error('ERP allocation changed. Review a fresh summary before saving.'), { status: 409 });
      const plan = await manualDispatchPlan(db, line, fresh, actor);
      assertManualSummary(plan, summaryToken);
      if (plan.summary.mode === 'ALREADY_RECORDED') return transition(db, line, {
        overrides: fresh.overrides, processingState: 'ALREADY_RECORDED', erpTransactionId: plan.existing.id, erpTransactions: [plan.existing],
        existingDispatch: plan.existing, verifiedAt: new Date(), manualSaveSummary: plan.summary, flags: [], lastTechnicalError: '',
      }, { actor: actorValue(actor), outcome: 'ALREADY_RECORDED', transactionId: plan.existing.id, message: 'Fresh manual-entry summary verified the existing document; no new ERP write.', resolved: true });
      const payloads = plan.payloads;
      const balance = plan.balance;
      const linkedVerification = plan.summary.mode === 'INVOICE_ONLY' ? {
        invoiceNo: payloads[0].invoiceNo, deliveries: plan.linked,
      } : null;
      const itemVerification = { jobNo: target.jobNo, jobCardId: target.jobCardId, serialNumber: target.serialNumber,
        itemName: target.itemName, itemCode: target.itemCode || '', partyName: target.partyName, before: balance.dispatchedQty,
        expected: plan.summary.resultingDispatched };
      const submission = { status: 'SUBMITTING', approvedAt: new Date(), approvedBy: actorValue(actor), note,
        attemptId, previousFlags: line.flags || [], quantityValidated: true, summary: plan.summary };
      line = await transition(db, line, { overrides, manualSubmission: submission, processingState: 'POSTING', attemptId,
        manualSaveSummary: plan.summary, manualLinkedDeliveryVerification: linkedVerification,
        writeIntentAt: new Date(), writeMode: dispatchWriteMode(), writePayloads: payloads,
        writeVerificationOptions: { strictDocument: true, requireItemMapping: true }, manualItemVerification: itemVerification, postingProvenance: provenance,
        flags: [{ code: 'manual_direct_submission', severity: 'visibility', reason: 'Reviewer approved business exceptions after live ERP JOB/S.No resolution.' }],
      }, { actor: actorValue(actor), outcome: 'MANUAL_REVIEW_APPROVED', attemptId,
        apiCall: { stage: 'prepared_not_sent', payloads }, message: note, resolved: false });
      let response, error, verification;
      try {
        if (plan.summary.mode === 'LINK_DELIVERY') {
          response = await patchDispatchTransaction(plan.existing.id, { dnNo: source.voucherNumber, linkedDnNos: source.voucherNumber }, { idempotencyKey: attemptId, auth: 'service' });
          const saved = await getDispatchTransactionById(plan.existing.id);
          const unchanged = ['id', 'invoiceNo', 'jobCardNo', 'jobCardId', 'dispatchOrderId', 'itemName', 'partyName', 'dispatchQty', 'effectiveQty', 'rate', 'jobValue']
            .every(key => sameManualSnapshotField(key, saved, plan.existing));
          if (!unchanged || saved?.dnNo !== source.voucherNumber) throw Object.assign(Error('Existing invoice/D/N link needs ERP verification. No new physical delivery was sent.'), { unknownOutcome: true });
          verification = { complete: true, verified: [saved], missing: [] };
        } else response = await recordManualDispatchPayloads(payloads, { idempotencyKey: attemptId });
      }
      catch (failure) { error = failure; }
      // A rejection is retained as a rejected manual submission, never a success.
      const rejected = error && !error.unknownOutcome && Number(error.status) >= 400 && Number(error.status) < 500
        || error?.code === 'DISPATCH_WRITES_DISABLED';
      let balanceReadback;
      if (!rejected) {
        // Both reads must start after the write settles, but neither depends
        // on the other's result. Drain both before deciding whether to succeed.
        const [transactions, itemBalance] = await Promise.allSettled([
          verification ? Promise.resolve(verification) : verifyDispatchPayloads(payloads, { strictDocument: true, requireItemMapping: true }),
          readDispatchItemBalance(itemVerification),
        ]);
        if (transactions.status === 'fulfilled') verification = transactions.value;
        else error ||= transactions.reason;
        if (itemBalance.status === 'fulfilled') balanceReadback = itemBalance.value;
        else error ||= itemBalance.reason;
      }
      let itemVerified = false;
      if (verification?.complete) {
        // ERP aggregates can lag the transaction readback. If the parallel
        // read returned a valid but old balance, take one fresh read now,
        // matching the previous sequential ordering. Never replay the write
        // or automatically retry a failed/timed-out balance request.
        if (Number.isFinite(balanceReadback?.dispatchedQty) && balanceReadback.dispatchedQty !== itemVerification.expected) {
          try { balanceReadback = await readDispatchItemBalance(itemVerification); }
          catch (failure) { error ||= failure; balanceReadback = undefined; }
        }
        itemVerified = balanceReadback?.dispatchedQty === itemVerification.expected;
        if (!itemVerified) error ||= Error('ERP transaction exists, but the JOB item dispatched quantity has not been verified. Verify this request; do not submit it again.');
        if (itemVerified && linkedVerification) {
          try {
            for (const expected of linkedVerification.deliveries) {
              const saved = await getDispatchTransactionById(expected.id);
              if (saved?.invoiceNo === linkedVerification.invoiceNo) continue;
              if (!saved || saved.invoiceNo || ['id', 'dnNo', 'challanNo', 'jobCardNo', 'jobCardId', 'dispatchOrderId', 'itemName', 'partyName', 'dispatchQty', 'effectiveQty', 'rate', 'jobValue']
                .some(key => !sameManualSnapshotField(key, saved, expected)))
                throw Error('D/N allocation changed before invoice mapping. Verify the existing invoice; do not submit it again.');
              const patch = { invoiceNo: linkedVerification.invoiceNo };
              line = await transition(db, line, { manualDeliveryLinkAttempts: {
                ...(line.manualDeliveryLinkAttempts || {}), [expected.id]: { status: 'SENDING', at: new Date(), patch },
              } }, { actor: actorValue(actor), outcome: 'POSTING', attemptId,
                apiCall: { method: 'PATCH', transactionId: expected.id, patch }, message: 'Link the verified existing D/N to this invoice without changing physical quantity.', resolved: false });
              await patchDispatchTransaction(expected.id, patch, { idempotencyKey: `${attemptId}:dn:${expected.id}`, auth: 'service' });
            }
            itemVerified = await manualDeliveryLinksVerified(linkedVerification);
          }
          catch (failure) { error ||= failure; itemVerified = false; }
          if (!itemVerified) error ||= Error('Invoice billing exists with zero added quantity, but its D/N ownership link needs ERP verification. Do not submit another invoice.');
        }
      }
      const complete = verification?.complete === true && verification.verified?.length === payloads.length && itemVerified;
      const state = complete ? 'POSTED' : rejected ? 'REVIEW_REQUIRED' : 'VERIFICATION_REQUIRED';
      const status = complete ? 'POSTED' : rejected ? 'REJECTED' : 'PENDING';
      const reason = complete ? '' : String(error?.message || 'ERP has not confirmed this manual submission.');
      return await transition(db, line, { processingState: state,
        manualSubmission: { ...submission, status, submittedAt: new Date(), error: reason },
        ...(complete && line.manualDeliveryLinkAttempts ? { manualDeliveryLinkAttempts: Object.fromEntries(
          Object.entries(line.manualDeliveryLinkAttempts).map(([key, attempt]) => [key, { ...attempt, status: 'VERIFIED', verifiedAt: new Date() }]),
        ) } : {}),
        erpResponse: response || (error ? { status: error.status || null, body: error.body || { error: reason } } : null), erpTransactions: verification?.verified || [],
        erpTransactionId: complete ? verification.verified[0].id : null,
        verifiedAt: complete ? new Date() : null, lastTechnicalError: reason,
      }, { actor: actorValue(actor), outcome: state, attemptId,
        apiResponse: response || { error: reason }, message: complete ? 'Manual ERP submission verified.' : `Manual approval recorded; ERP ${status.toLowerCase()}: ${reason}`, resolved: complete });
    });
  } finally {
    await db.collection('dispatch_documents').updateOne({ companyKey: line.companyKey, voucherGuid: line.voucherGuid, 'writeLock.attemptId': attemptId }, { $unset: { writeLock: '' } });
  }
}

// A dedicated reviewer action accepts the displayed quantity/customer/source
// exceptions together. Keep fresh identity checks and ERP readback authoritative.
export async function approveAndSubmitDispatchLine(db, id, { version, corrections = {}, manualQuantitySummary } = {}, actor) {
  if (actor?.type !== 'user' || !actor.userId) throw Object.assign(Error('Sign in to approve and submit this item.'), { status: 403 });
  let line = await lineRecord(db, id);
  if (!line) throw Object.assign(Error('Dispatch line not found.'), { status: 404 });
  if (Number(line.version || 0) !== Number(version)) throw Object.assign(Error('This dispatch row changed. Refresh before approving.'), { status: 409 });
  if (['POSTING', 'VERIFICATION_REQUIRED'].includes(line.processingState)) return verifyDispatchLine(db, id, { actor });
  if (['POSTED', 'ALREADY_RECORDED'].includes(line.processingState)) return line;
  if (!OPEN_STATES.has(line.processingState) || line.attemptId || line.erpTransactionId)
    throw Object.assign(Error('Review the source or verify its existing ERP attempt before approving.'), { status: 409 });
  if (!dispatchWritesEnabled()) throw Object.assign(Error('ERP posting is disabled on this server.'), { status: 503 });
  const reviewerNote = String(corrections.note || '').trim();
  const approvalNote = 'Reviewer manually approved the displayed source details, dispatch quantity and matching ERP customer for this item.';
  const note = reviewerNote.length >= 10 ? reviewerNote : [reviewerNote, approvalNote].filter(Boolean).join('. ');
  await appendDispatchAudit(db, line, { actor: actorValue(actor), outcome: 'MANUAL_REVIEW_APPROVED',
    message: note, flags: line.flags || [], resolved: false });
  const changed = Object.keys(corrections.values || {}).length || corrections.quantitySplits?.length
    || corrections.sameCustomer || corrections.confirmQuantityException || corrections.confirmSourceReview || corrections.previousYearEntryId !== undefined;
  if (changed || line.reviewHold) line = await saveDispatchOverride(db, id, { ...corrections,
    confirmSourceReview: Boolean(line.reviewHold || corrections.confirmSourceReview),
    version: line.version, note, processWithUpload: false }, actor);
  else line = await evaluateDispatchLine(db, line._id, { actor, autoPost: false, strictDocument: true });
  // Source review can reveal a buyer exception; confirming that buyer can in
  // turn reveal a quantity exception. Resolve each with the existing audited
  // workflow instead of treating the last displayed flag as the only issue.
  for (let pass = 0; pass < 3 && OPEN_STATES.has(line.processingState); pass++) {
    const sameCustomer = dispatchBuyerConfirmationOption(line);
    const confirmSourceReview = Boolean(line.reviewHold);
    if (!sameCustomer && !confirmSourceReview) break;
    line = await saveDispatchOverride(db, id, { version: line.version, note,
      quantitySplits: line.overrides?.quantitySplits || [],
      ...(sameCustomer ? { sameCustomer } : {}),
      ...(confirmSourceReview ? { confirmSourceReview: true } : {}),
      processWithUpload: false,
    }, actor);
  }
  return postDispatchLine(db, id, { actor, expectedVersion: line.version, manualPost: true, manualQuantitySummary });
}

export async function postDispatchLine(db, id, { actor, expectedVersion, manualPost = false, manualQuantitySummary } = {}) {
  let line = await lineRecord(db, id);
  if (!line) throw Object.assign(new Error("Dispatch line not found."), { status: 404 });
  if (expectedVersion !== undefined && Number(line.version || 0) !== Number(expectedVersion)) throw Object.assign(Error('This dispatch row changed. Refresh before posting.'), { status: 409 });
  if (["POSTED", "ALREADY_RECORDED"].includes(line.processingState)) return line;
  if (line.deliveryWrite) return verifyDeliveryReconciliation(db, line, actorValue(actor), deliveryIo());
  if (line.attemptId && ['POSTING', 'VERIFICATION_REQUIRED'].includes(line.processingState)) return verifyDispatchLine(db, id, { actor });
  const deliveryResult = await postDeliveryReconciliation(db, line, actorValue(actor), { manualPost, summaryToken: manualQuantitySummary?.token }, deliveryIo());
  if (deliveryResult) return deliveryResult;
  if (await nonJobContext(db, line, nonJobIo())) {
    if (['POSTING', 'VERIFICATION_REQUIRED'].includes(line.processingState)) return verifyNonJob(db, line, actorValue(actor), nonJobIo());
    return postNonJob(db, line, actorValue(actor), { manualPost }, nonJobIo());
  }
  if (manualPost && (actor?.type !== 'user' || !actor.userId)) throw Object.assign(Error('Sign in to save this entry in ERP.'), { status: 403 });
  if (line.processingState === 'SOURCE_CHANGED_AFTER_POST' && actor?.type === 'mcp') {
    if (line.amendment?.status === 'VERIFICATION_REQUIRED') return verifyDispatchAmendment(db, line._id, { version: line.version }, actor);
    const preview = await previewDispatchAmendment(db, line._id);
    if (!preview.canApprove) throw Object.assign(Error(preview.reasons.join(' ')), { status: 409 });
    return approveDispatchAmendment(db, line._id, { version: line.version, token: preview.token, approved: true,
      note: 'Explicit MCP posting action reconciled the revised original document on its existing ERP transaction.' }, actor);
  }
  if (OPEN_STATES.has(line.processingState) && (manualPost || actor?.type === 'automatic-ai-review' || line.processingState !== 'READY_TO_POST')) {
    line = await evaluateDispatchLine(db, line._id, { actor, autoPost: false, strictDocument: manualPost || actor?.type === 'automatic-ai-review' });
    if (['POSTED', 'ALREADY_RECORDED'].includes(line.processingState)) return line;
  }
  if (manualPost && line.processingState !== 'READY_TO_POST') {
    if (!/delivery|^dn$/i.test(line.voucherTypeName || '') && effectiveSource(line).linkedDnNos
      && String(effectiveSource(line).linkedDnNos).split(/[\s,]+/).filter(Boolean).length > 1) {
      const verifiedLinkedDnPayloads = await verifyLinkedNotes(db, [line]);
      line = await evaluateDispatchLine(db, line._id, { actor, autoPost: false, strictDocument: true,
        linkedDnQuantityVerified: true, verifiedLinkedDnPayloads });
    }
  }
  if (manualPost && line.processingState !== 'READY_TO_POST') {
    const issues = (line.flags || []).filter(flag => ['block', 'technical'].includes(flag.severity)).map(flag => flag.reason);
    const stateReasons = {
      SOURCE_OPTIONAL: 'This source is an optional accounting voucher and cannot be dispatched. Review the original document and its voucher type.',
      SOURCE_CANCELLED: 'This source voucher was cancelled. Cancelled entries cannot be saved in ERP.',
      SOURCE_REMOVED: 'This item is no longer present in the source. Refresh the source before reviewing it.',
      REJECTED: 'This source line was rejected. Review its rejection in the entry log.',
      SOURCE_CHANGED_AFTER_POST: 'This entry was already posted and its source changed. Reconcile the existing ERP transaction instead of creating another one.',
      POSTING: 'An ERP save is already in progress. Wait for verification before attempting another save.',
      VERIFICATION_REQUIRED: 'A previous ERP save needs verification. Verify the existing attempt; do not send it again.',
    };
    if (stateReasons[line.processingState]) issues.unshift(stateReasons[line.processingState]);
    throw Object.assign(Error(issues.join('\n') || 'This entry is not ready. Resolve its source details or verify any previous ERP write first.'), { status: 409, issues });
  }
  // All writes use the voucher lease, even if the source currently has only
  // one item. A concurrent source upload can change its item count or fields.
  const results = await postDispatchVoucher(db, line.companyKey, line.voucherGuid, {
    actor, expectedLineId: line._id, expectedVersion: Number(line.version || 0), manualPost, manualQuantitySummary,
  });
  return results.find(item => String(item._id) === String(line._id)) || results[0];
}

function pairedIo(db, actor, manualPost = false) {
  return {
    evaluate: id => evaluateDispatchLine(db, id, { actor, autoPost: false, strictDocument: true }),
    postDelivery: (note, pairedBilling) => postDispatchVoucher(db, note.companyKey, note.voucherGuid, { actor, pairedBilling, manualPost }),
    list: listDispatchTransactions, patch: patchDispatchTransaction, details: readDispatchTransactionDetails,
    instructions: async (source, payloads) => {
      const policy = applyStandingInstructions(source, payloads, await listStandingInstructions(db, { companyKey: source.companyKey }));
      if (policy.flags.length) throw Object.assign(Error(policy.flags.map(flag => flag.reason).join(' ')), { status: 409, code: 'STANDING_INSTRUCTION_BLOCKED' });
      return policy;
    },
    save: (row, fields) => transition(db, row, fields),
    audit: (row, event) => appendDispatchAudit(db, row, { actor: actorValue(actor), ...event }),
  };
}

export async function postDispatchVoucher(db, companyKey, voucherGuid, options = {}) {
  const selected = await db.collection('dispatch_lines').findOne({ companyKey, voucherGuid,
    ...(options.expectedLineId ? { _id: options.expectedLineId } : {}) });
  if (!selected) throw Object.assign(Error('Dispatch line not found.'), { status: 404 });
  return withClientAliases(selected.partyName, getClientAliases,
    () => postDispatchVoucherWithAliases(db, companyKey, voucherGuid, options), { fresh: true });
}

async function postDispatchVoucherWithAliases(db, companyKey, voucherGuid, options = {}) {
  const aiReview = options.actor?.type === 'automatic-ai-review';
  if (aiReview) {
    const selected = options.expectedLineId && await db.collection('dispatch_lines').findOne({ _id: options.expectedLineId, companyKey, voucherGuid });
    if (!(await dispatchAiPostingAllowed(db, selected, options.actor))) throw Object.assign(Error('AI posting authorization expired or its document/policy changed.'), { status: 409 });
    if (!/delivery|^dn$/i.test(selected.voucherTypeName || '') && dispatchSourceReferences(selected).linkedDnNos)
      throw Object.assign(Error('A linked invoice requires the normal verified delivery/invoice queue; AI will not create a second dispatch.'), { status: 409 });
  }
  if (options.manualPost && (options.actor?.type !== 'user' || !options.actor.userId)) throw Object.assign(Error('Sign in to save this entry in ERP.'), { status: 403 });
  const all = await db.collection('dispatch_lines').find({ companyKey, voucherGuid, sourcePresent: true }).toArray();
  const selected = options.expectedLineId && all.find(row => String(row._id) === String(options.expectedLineId));
  if (options.expectedLineId && (!selected || Number(selected.version || 0) !== Number(options.expectedVersion)))
    throw Object.assign(Error('This dispatch row changed. Refresh before posting.'), { status: 409 });
  if (!dispatchWritesEnabled()) throw Object.assign(Error('Dispatch writes are disabled on the hosted server.'), { status: 503 });
  const physicalRows = all.filter(row => !['charge_only', 'accounting_only'].includes(row.quantityRole));
  if (physicalRows.length === 1 && !TERMINAL_STATES.has(physicalRows[0].processingState)) {
    const row = physicalRows[0];
    if (row.deliveryWrite) return [await verifyDeliveryReconciliation(db, row, actorValue(options.actor), deliveryIo())];
    if (row.attemptId && ['POSTING', 'VERIFICATION_REQUIRED'].includes(row.processingState)) return [await verifyDispatchLine(db, row._id, { actor: options.actor })];
    if (await deliveryContext(db, row, actorValue(options.actor), deliveryIo())) {
      if (aiReview) throw Object.assign(Error('Use the authorized delivery/invoice queue for existing delivery links.'), { status: 409 });
      return [await postDeliveryReconciliation(db, row, actorValue(options.actor), {
        ...options, summaryToken: options.summaryToken || options.manualQuantitySummary?.token,
      }, deliveryIo())];
    }
  }
  const nonJobLines = [];
  for (const row of all.filter(row => row.quantityRole !== 'charge_only' && !TERMINAL_STATES.has(row.processingState))) {
    if (await nonJobContext(db, row, nonJobIo())) nonJobLines.push(row);
  }
  if (nonJobLines.length) {
    if (aiReview) throw Object.assign(Error('Non-job sales use the authorized client queue or manual summary, not an AI JOB assignment.'), { status: 409 });
    if (nonJobLines.length !== 1 || all.some(row => !TERMINAL_STATES.has(row.processingState) && row.quantityRole !== 'charge_only' && !nonJobLines.includes(row)))
      throw Object.assign(Error('Mixed or multiple non-job invoice items require explicit source allocation before posting.'), { status: 409 });
    return [await postNonJob(db, nonJobLines[0], actorValue(options.actor), options, nonJobIo())];
  }
  const linkedInvoice = all.some(row => !/delivery|^dn$/i.test(row.voucherTypeName || '') && effectiveSource(row).linkedDnNos);
  if (aiReview && linkedInvoice) throw Object.assign(Error('Linked invoice allocation needs the verified invoice/delivery queue; automatic AI review cannot post other items.'), { status: 409 });
  if (linkedInvoice) {
    if (options.manualPost && all.filter(row => !['POSTED', 'ALREADY_RECORDED'].includes(row.processingState) && row.quantityRole !== 'charge_only').length > 1)
      throw Object.assign(Error('This linked invoice has multiple unresolved items. Review the full invoice allocation and use the voucher posting queue.'), { status: 409 });
    if (all.some(row => row.voucherDate < dispatchProgressFrom)) throw Object.assign(Error('Dispatch posting is limited to document dates from 1 April 2026 onwards.'), { status: 409 });
    if (await conflictingVoucherNumber(db, all[0])) throw Object.assign(Error('Repeated invoice source identity requires reconciliation.'), { status: 409 });
    if (options.receivedPushRunId) {
      const run = await db.collection('dispatch_push_runs').findOne({ _id: options.receivedPushKey || 'received-push', runId: options.receivedPushRunId, status: 'BUSY' });
      const target = run?.queue?.[run.cursor];
      if (target?.companyKey !== companyKey || target?.voucherGuid !== voucherGuid || (run.actor?.type === 'automatic-received' && !(await receivedAutomationAllowed(db, run))))
        throw Object.assign(Error('This voucher is not authorized by the active received-data push run.'), { status: 409 });
    } else if (!options.manualPost && !aiReview && options.actor?.type !== 'mcp' && all.some(row => row.reportOnly || row.syncMode !== 'LIVE'))
      throw Object.assign(Error('Report-only vouchers need an explicit authorized posting action.'), { status: 409 });
    const paired = await postPairedInvoice(db, all, options, pairedIo(db, options.actor, options.manualPost));
    if (paired) return paired;
  }
  const rows = await db.collection('dispatch_lines').find({ companyKey, voucherGuid, sourcePresent: true, processingState: 'READY_TO_POST',
    ...((options.manualPost || aiReview) && options.expectedLineId ? { _id: options.expectedLineId } : {}) }).toArray();
  return withPostingOrderLocks(db, companyKey, rows.flatMap(row => row.proposedPayloads || []),
    () => postDispatchVoucherLocked(db, companyKey, voucherGuid, { ...options,
      capacityAllocationKeys: rows.flatMap(row => row.proposedPayloads || []).filter(p => p.dispatchType !== 'Only for Invoice').map(postingAllocationKey) }));
}

async function refreshPostingCapacity(db, companyKey, lines, attemptId, manualQuantitySummary) {
  const rules = await listPostingRules(db, { companyKey });
  const groups = new Map();
  for (const line of lines) for (const payload of line.proposedPayloads || []) {
    if (payload.dispatchType === 'Only for Invoice') continue;
    const key = postingAllocationKey(payload);
    if (!groups.has(key)) groups.set(key, { payload, source: effectiveSource(line), quantity: 0, lines: new Set() });
    const group = groups.get(key);
    if (group.payload.partyName !== payload.partyName) throw Object.assign(Error('Conflicting parties share an ERP order.'), { status: 409 });
    group.quantity += Number(payload.effectiveQty ?? payload.dispatchQty);
    group.lines.add(line);
  }
  if (manualQuantitySummary && groups.size) {
    const payload = [...groups.values()][0].payload;
    const balance = await readDispatchItemBalance({ jobNo: manualQuantitySummary.job, jobCardId: payload.jobCardId,
      serialNumber: manualQuantitySummary.serial, itemCode: payload.itemCode,
      partyName: manualQuantitySummary.erpBuyer, itemName: manualQuantitySummary.itemName });
    const requested = [...groups.values()].reduce((sum, group) => sum + group.quantity, 0);
    if (balance.dispatchedQty !== manualQuantitySummary.alreadyDispatched || requested !== manualQuantitySummary.additionalPhysicalQuantity)
      throw Object.assign(Error('ERP quantity changed after the summary. Review a fresh quantity summary before saving.'), { status: 409 });
  }
  if (!groups.size) return;
  const uncertain = await db.collection('dispatch_lines').find({ companyKey, processingState: { $in: ['POSTING', 'VERIFICATION_REQUIRED'] } }).toArray();
  for (const row of uncertain) {
    if (row.attemptId === attemptId) continue;
    if ((row.writePayloads || row.proposedPayloads || []).some(payload => [...groups.values()].some(group =>
      (payload.dispatchOrderId && String(payload.dispatchOrderId) === String(group.payload.dispatchOrderId))
      || (Number(payload.jobCardNo) === Number(group.payload.jobCardNo) && String(payload.itemName).trim() === String(group.payload.itemName).trim()))))
      throw Object.assign(Error('An earlier dispatch on this order needs ERP verification before posting more quantity.'), { status: 409 });
  }
  for (const [key, group] of groups) {
    // A manual approval cannot lift the saved cumulative quantity limit.
    const overrides = { confirmQuantityException: false };
    const [orders, transactions, entries] = await Promise.all([
      listDispatchOrders({ jobCardNo: group.payload.jobCardNo }), listDispatchTransactions({ jobCardNo: group.payload.jobCardNo }),
      group.payload._fmsAllocation ? findFmsEntries({ jobNo: String(group.payload.jobCardNo), serialNumber: String(group.payload._fmsAllocation.serialNumber), voucherDate: group.source.voucherDate,
        includePreviousYears: Boolean(group.source.overrides?.previousYearJob) }) : [],
    ]);
    const deliveryMatch = planDeliveryReconciliation({ ...group.source, itemName: group.payload.itemName,
      partyName: group.payload.partyName, jobReference: String(group.payload.jobCardNo) }, transactions);
    if (deliveryMatch) throw Object.assign(Error('This delivery is already recorded in ERP. Recheck to link its invoice without adding physical quantity.'), { status: 409 });
    let audit;
    if (group.payload._fmsAllocation) {
      const fresh = fmsDispatchAllocation(group.source, entries, orders)?._fmsAllocation;
      if (!fresh || JSON.stringify(fresh) !== JSON.stringify(group.payload._fmsAllocation))
        throw Object.assign(Error('The verified FMS allocation changed. Recheck this entry before posting.'), { status: 409 });
      if (fresh.legacyPreviousYear) {
        const balance = await readDispatchItemBalance(fresh);
        if (!overrides.confirmQuantityException && (!Number.isFinite(Number(balance.pendingQty)) || group.quantity > Number(balance.pendingQty)))
          throw Object.assign(Error('Dispatch quantity exceeds the verified previous-year ERP pending balance. Recheck this item.'), { status: 409 });
      }
      audit = fmsPostingCapacity(group.source, fresh, group.quantity, rules, transactions, overrides);
    } else {
      const order = orders.find(order => String(order.id) === key);
      if (!order) throw Object.assign(Error(`ERP order ${key} no longer exists. Recheck this dispatch.`), { status: 409 });
      if (String(order.jobCardNo) !== String(group.payload.jobCardNo) || String(order.itemName).trim() !== String(group.payload.itemName).trim())
        throw Object.assign(Error(`ERP order ${key} product or JOB changed. Recheck this dispatch.`), { status: 409 });
      // Evaluation selected the ERP buyer from FY/JC/S.No. Recheck that
      // identity against the fresh order rather than the original Tally label.
      if (String(order.partyName || '').trim() !== String(group.payload.partyName || '').trim()
        || (group.payload.jobCardId != null && Number(order.jobCardId) !== Number(group.payload.jobCardId)))
        throw Object.assign(Error('The ERP order customer or job card changed. Recheck this entry.'), { status: 409 });
      audit = postingCapacity({ ...group.source, partyName: group.payload.partyName }, order, group.quantity, rules, transactions, overrides);
    }
    if (manualQuantitySummary && audit.tolerancePercent !== manualQuantitySummary.tolerancePercent)
      throw Object.assign(Error('Client tolerance changed after the summary. Review the new quantity allowance.'), { status: 409 });
    for (const line of group.lines) {
      if (manualQuantitySummary) line.manualSaveSummary = manualQuantitySummary;
      line.postingRuleAudit = [...(line.postingRuleAudit || []).filter(a => String(a.allocationKey || a.orderId) !== key), audit];
      line.proposedPayloads = line.proposedPayloads.map(payload => payload.dispatchType !== 'Only for Invoice' && postingAllocationKey(payload) === key ? { ...payload, isAdhoc: audit.isAdhoc } : payload);
      const persisted = await db.collection('dispatch_lines').updateOne({ _id: line._id, attemptId, processingState: 'POSTING' },
        { $set: { ...(manualQuantitySummary ? { manualSaveSummary: manualQuantitySummary } : {}), postingRuleAudit: line.postingRuleAudit, proposedPayloads: line.proposedPayloads, writePayloads: line.proposedPayloads } });
      if (persisted.matchedCount !== 1) throw Object.assign(Error('The posting intent changed before its rule evidence was saved. No ERP request was sent.'), { status: 409 });
    }
  }
}

async function postDispatchVoucherLocked(db, companyKey, voucherGuid, { actor, expectedLineId, expectedVersion, receivedPushRunId, receivedPushKey = 'received-push', verifiedLinkedDnPayloads = [], capacityAllocationKeys = [], pairedBilling, manualPost = false, manualQuantitySummary } = {}) {
  let receivedPushAuthorized = false;
  let automaticRun;
  if (receivedPushRunId) {
    const run = await db.collection('dispatch_push_runs').findOne({ _id: receivedPushKey, runId: receivedPushRunId, status: 'BUSY' });
    if (run?.actor?.type === 'automatic-received' && !(await receivedAutomationAllowed(db, run))) {
      throw Object.assign(new Error('Automatic received-data posting has been disabled. No new write was sent.'), { status: 409 });
    }
    if (run?.actor?.type === 'automatic-received') automaticRun = run;
    const selected = run?.queue?.[run.cursor];
    receivedPushAuthorized = selected?.companyKey === companyKey && selected?.voucherGuid === voucherGuid;
    if (!receivedPushAuthorized) throw Object.assign(new Error('This voucher is not authorized by the active received-data push run.'), { status: 409 });
  }
  const verificationOptions = { strictDocument: true };
  const lines = await db.collection("dispatch_lines").find({ companyKey, voucherGuid, sourcePresent: true, processingState: { $nin: ["SOURCE_REMOVED", "SOURCE_CANCELLED", "SOURCE_OPTIONAL"] } }).sort({ sourceLineIndex: 1 }).toArray();
  if (!lines.length) throw Object.assign(new Error("No dispatch lines exist for this voucher."), { status: 404 });
  if (await conflictingVoucherNumber(db, lines[0])) throw Object.assign(new Error('This voucher number already exists under another source identity. Reconcile the original voucher; a second ERP entry is blocked.'), { status: 409 });
  if (lines.some(line => line.voucherDate && line.voucherDate < dispatchProgressFrom)) {
    throw Object.assign(new Error('Dispatch posting is limited to document dates from 1 April 2026 onwards.'), { status: 409 });
  }
  const selected = expectedLineId && lines.find((line) => String(line._id) === String(expectedLineId));
  if (expectedLineId && (!selected || Number(selected.version || 0) !== Number(expectedVersion))) throw Object.assign(new Error("This dispatch row changed. Refresh before posting."), { status: 409 });
  const reviewBlock = lines.filter(line => manualPost && expectedLineId ? String(line._id) === String(expectedLineId) : line.processingState === 'READY_TO_POST' || String(line._id) === String(expectedLineId)).map(dispatchSourcePostingBlock).find(Boolean);
  if (reviewBlock) throw Object.assign(new Error(reviewBlock), { status: 409 });
  if (lines.some(line => dispatchSourcePostingBlock(line) && !TERMINAL_STATES.has(line.processingState) && line.quantityRole !== 'charge_only')
    && !/delivery|^dn$/i.test(lines[0].voucherTypeName || '')
    && lines.some(line => dispatchSourceReferences(line).linkedDnNos)) {
    throw Object.assign(new Error('A linked invoice cannot post while a source item still awaits allocation or approval.'), { status: 409 });
  }
  const aiReview = actor?.type === 'automatic-ai-review';
  const readyLines = lines.filter((line) => line.processingState === "READY_TO_POST" && (!(manualPost || aiReview) || !expectedLineId || String(line._id) === String(expectedLineId)));
  if (lines.some((line) => line.processingState === "SOURCE_CHANGED_AFTER_POST")) throw Object.assign(new Error("A previously posted source line changed in Tally. Reconcile that ERP entry before posting this voucher."), { status: 409 });
  if (lines.some((line) => ["POSTING", "VERIFICATION_REQUIRED"].includes(line.processingState))) throw Object.assign(new Error("Verify the previous ERP write outcome for every voucher line before attempting another write."), { status: 409 });
  if (!readyLines.length || (selected && selected.processingState !== "READY_TO_POST")) throw Object.assign(new Error("No selected voucher line is ready to post."), { status: 409 });
  if (aiReview && (readyLines.length !== 1 || !(await dispatchAiPostingAllowed(db, readyLines[0], actor)))) throw Object.assign(Error('This item is not authorized by the saved AI review.'), { status: 409 });
  if (!receivedPushAuthorized && !manualPost && !aiReview && actor?.type !== 'mcp' && readyLines.some((line) => line.reportOnly || line.syncMode !== "LIVE")) throw Object.assign(new Error("Report-only or backfill vouchers cannot post to ERP."), { status: 409 });
  if (!dispatchWritesEnabled()) throw Object.assign(new Error("Dispatch writes are disabled on the hosted server."), { status: 503 });
  await assertDispatchLearningCurrent(db, readyLines);
  const payloads = readyLines.flatMap((line) => line.proposedPayloads || []);
  if (payloads.some(p => p.dispatchType !== 'Only for Invoice' && !capacityAllocationKeys.includes(postingAllocationKey(p))))
    throw Object.assign(Error('The ERP order allocation changed while acquiring posting locks. Recheck before posting.'), { status: 409 });
  if (receivedPushAuthorized) {
    const keys = payloads.map(payload => JSON.stringify([payload.challanNo, payload.invoiceNo, payload.dnNo, payload.jobCardNo, payload.itemName, payload.dispatchQty]));
    if (new Set(keys).size !== keys.length) throw Object.assign(new Error('Repeated indistinguishable item payloads require manual allocation before pushing.'), { status: 409 });
  }
  if (readyLines.some((line) => !Array.isArray(line.proposedPayloads) || !line.proposedPayloads.length)) throw Object.assign(new Error("A verified ERP payload is missing for a ready voucher line."), { status: 409 });
  if (new Set(payloads.map((item) => item.challanNo)).size !== 1) throw Object.assign(new Error("A batch voucher must have one consistent challan number."), { status: 409 });
  if (lines.length > 1 && dispatchWriteMode() !== "legacy-batch") throw Object.assign(new Error("Multi-item vouchers require the legacy batch dispatch contract."), { status: 503 });
  const knownSiblingPayloads = [...lines.filter((line) => ["POSTED", "ALREADY_RECORDED"].includes(line.processingState)).flatMap(savedDispatchPayloads), ...(receivedPushAuthorized ? verifiedLinkedDnPayloads : [])];
  const attemptId = randomUUID();
  const locked = await db.collection("dispatch_documents").findOneAndUpdate(
    { companyKey, voucherGuid, $or: [{ writeLock: { $exists: false } }, { "writeLock.expiresAt": { $lt: new Date() } }] },
    { $set: { writeLock: { attemptId, expiresAt: new Date(Date.now() + 5 * 60_000) } } },
    { returnDocument: "after" },
  );
  if (!locked) throw Object.assign(new Error("Another write attempt is in progress for this voucher."), { status: 409 });
  const claimed = [];
  try {
    const current = await db.collection('dispatch_lines').find({ companyKey, voucherGuid, sourcePresent: true,
      processingState: { $nin: ['SOURCE_REMOVED', 'SOURCE_CANCELLED', 'SOURCE_OPTIONAL'] } }).toArray();
    const snapshot = rows => JSON.stringify(rows.map(row => [String(row._id), Number(row.version || 0), row.processingState,
      row.sourceAlterId, row.sourceFingerprint, row.reportOnly, row.syncMode, row.sourceLineIndex, row.proposedPayloads])
      .sort((left, right) => left[0].localeCompare(right[0])));
    if (snapshot(current) !== snapshot(lines) || (locked.documentState && locked.documentState !== 'RECEIVED')
      || (locked.alterId !== undefined && current.some(row => row.sourceAlterId !== undefined && Number(row.sourceAlterId) !== Number(locked.alterId)))) {
      throw Object.assign(new Error('The source voucher changed before its write lease was acquired. Refresh and recheck its current items.'), { status: 409 });
    }
    for (const row of readyLines) await assertLinkedInvoiceReferencesCurrent(db, row);
    for (const row of readyLines) {
      const source = effectiveSource(row);
      assertPrintedDeliveryReferences(row, source);
      if (!/delivery|^dn$/i.test(row.voucherTypeName || '') && source.linkedDnNos
        && row.proposedPayloads.some(payload => payload.dispatchType !== 'Only for Invoice' || Number(payload.effectiveQty) !== 0))
        throw Object.assign(Error('An invoice referencing delivery notes must add zero physical quantity. Recheck its billing allocation.'), { status: 409 });
    }
    if (readyLines.some(row => row.proposedPayloads?.some(payload => payload.dispatchType === 'Only for Invoice'))) {
      const linked = readyLines.filter(row => row.proposedPayloads?.some(payload => payload.dispatchType === 'Only for Invoice'));
      const verified = await verifyLinkedNotes(db, linked, { attachTransactionIds: true });
      knownSiblingPayloads.push(...verified);
      if (linked.some(row => row.proposedPayloads.some(payload => payload.dispatchType !== 'Only for Invoice' || Number(payload.effectiveQty) !== 0)))
        throw Object.assign(Error('Linked invoice billing must add zero physical quantity.'), { status: 409 });
    }
    try {
      for (const line of readyLines) {
        claimed.push(await transition(db, line, { processingState: "POSTING", attemptId, writeIntentAt: new Date(), writeMode: dispatchWriteMode(), writePayloads: line.proposedPayloads, writeVerificationOptions: verificationOptions }, { actor: actorValue(actor), outcome: "POSTING", attemptId, apiCall: { stage: 'prepared_not_sent', candidatePayloads: line.proposedPayloads }, message: "ERP batch write intent persisted. Candidate fields are internal evidence; the final wire payload is recorded after preflight.", resolved: false }));
      }
    } catch (error) {
      for (const line of claimed) await transition(db, line, { processingState: "READY_TO_POST", attemptId: null, writePayloads: null }, { actor: actorValue(actor), outcome: "READY_TO_POST", message: "Batch claim failed before any ERP request; write intent released.", resolved: false });
      throw error;
    }
  async function settle(verification, response, error) {
    const results = [];
    const allocations = allocateDispatchTransactions(claimed.map(line => line.proposedPayloads || []), verification?.verified || [], verificationOptions);
    for (const [index, line] of claimed.entries()) {
      const matches = allocations[index].matched;
      const complete = allocations[index].complete;
      const state = complete ? error ? "ALREADY_RECORDED" : "POSTED" : error?.status === 409 ? "REVIEW_REQUIRED" : "VERIFICATION_REQUIRED";
      const flags = state === "REVIEW_REQUIRED" ? [...(line.flags || []), { code: "write_409_unclassified", severity: "block", reason: DISPATCH_FLAG_REASONS.write_409_unclassified }] : line.flags || [];
      results.push(await transition(db, line, { processingState: state, flags, erpResponse: response || null, erpTransactions: matches, erpTransactionId: matches[0]?.id || null, verifiedAt: complete ? new Date() : null, lastTechnicalError: complete ? "" : String(error?.message || "ERP batch write could not be fully verified.").slice(0, 1000) }, { actor: actorValue(actor), outcome: state, attemptId, flags, apiResponse: response || { error: String(error?.message || "Unverified") }, transactionId: matches[0]?.id, message: complete ? `ERP batch line verified by natural key.${line.postingProvenance?.attemptId === attemptId ? ` Posted by ${line.postingProvenance.createdBy}.` : ''}` : "ERP batch line is unverified; resend is blocked.", resolved: complete }));
    }
    return results;
  }
  let erpRequestStarted = false;
  try {
    const duplicate = await duplicateBeforeWrite(payloads, knownSiblingPayloads, verificationOptions);
    // Await settlement so the voucher lock covers all persisted outcomes.
    if (duplicate.duplicate) return await settle(duplicate.verification, duplicate, { message: "Existing ERP transactions" });
    if (duplicate.conflict) return await settle(duplicate.verification, duplicate, { status: 409, message: "ERP identifiers already exist without a complete line match." });
    if (automaticRun && !(await receivedAutomationAllowed(db, automaticRun))) {
      const paused = [];
      for (const line of claimed) paused.push(await transition(db, line,
        { processingState: 'READY_TO_POST', attemptId: null, writePayloads: null, writeIntentAt: null },
        { actor: actorValue(actor), outcome: 'READY_TO_POST', message: 'Automatic processing stopped before the ERP request; no write was sent.', resolved: false }));
      return paused;
    }
    await refreshPostingCapacity(db, companyKey, claimed, attemptId, manualQuantitySummary);
    if (pairedBilling) {
      const invoice = await db.collection('dispatch_lines').find({ companyKey, voucherGuid: pairedBilling.voucherGuid, sourcePresent: true }).toArray();
      const items = invoice.filter(row => row.quantityRole !== 'charge_only');
      const snapshot = rows => JSON.stringify(rows.map(row => [String(row._id), row.version, row.processingState, row.sourceFingerprint]).sort());
      if (!/delivery|^dn$/i.test(lines[0].voucherTypeName || '') || snapshot(invoice) !== pairedBilling.signature
        || items.some(row => row.attemptId || row.erpTransactionId || dispatchSourcePostingBlock(row)
          || effectiveSource(row).linkedDnNos !== lines[0].voucherNumber))
        throw Object.assign(Error('The verified paired invoice changed before its billable delivery was written.'), { status: 409 });
      // This DN has an already verified, paying invoice. Declare it billable at
      // creation: ERP PATCH cannot change that flag later. Its DN values stay unset
      // until the separate, verified invoice attachment updates this same row.
      for (const line of claimed) {
        line.proposedPayloads = line.proposedPayloads.map(payload => ({ ...payload, isBillable: true }));
        const saved = await db.collection('dispatch_lines').updateOne({ _id: line._id, attemptId, processingState: 'POSTING' },
          { $set: { proposedPayloads: line.proposedPayloads, writePayloads: line.proposedPayloads, pairedBilling } });
        if (saved.matchedCount !== 1) throw Object.assign(Error('The paired delivery intent changed; no ERP write was sent.'), { status: 409 });
      }
    }
    // Reread user instructions immediately before sending, including cached ready rows.
    const standingRules = await listStandingInstructions(db, { companyKey });
    for (const line of claimed) {
      const policy = applyStandingInstructions(effectiveSource(line), line.proposedPayloads || [], standingRules);
      if (policy.flags.length) throw Object.assign(Error(policy.flags.map(flag => flag.reason).join(' ')), { status: 409, code: 'STANDING_INSTRUCTION_BLOCKED' });
      line.proposedPayloads = policy.payloads;
      line.appliedStandingInstructions = policy.applied;
      line.clientAliasEvidence = clientAliasEvidence();
      line.postingProvenance = dispatchPostingProvenance(line, actor, attemptId);
      line.writePayloads = policy.payloads.map(payload => signedDispatchPayload(payload, line.postingProvenance));
      const saved = await db.collection('dispatch_lines').updateOne({ _id: line._id, attemptId, processingState: 'POSTING' },
        { $set: { proposedPayloads: policy.payloads, writePayloads: line.writePayloads, postingProvenance: line.postingProvenance, appliedStandingInstructions: policy.applied, clientAliasEvidence: line.clientAliasEvidence } });
      if (saved.matchedCount !== 1) throw Object.assign(Error('The posting intent changed before standing instructions were saved.'), { status: 409 });
    }
    const freshPayloads = claimed.flatMap(line => line.writePayloads || []);
    // Persist the rule version and cumulative quantities before sending isAdhoc.
    for (const line of claimed) await appendDispatchAudit(db, line, { actor: actorValue(actor), outcome: 'POSTING', attemptId,
      apiCall: { endpoint: '/api/dispatch/record', payloads: line.writePayloads }, message: `Fresh ERP order capacity and active client posting rules verified. Posted by ${line.postingProvenance.createdBy}.`, resolved: false });
    if (aiReview && !(await dispatchAiPostingAllowed(db, claimed[0], actor))) throw Object.assign(Error('AI processing stopped before the ERP request; no write was sent.'), { status: 409 });
    erpRequestStarted = true;
    const response = await recordDispatchPayloads(freshPayloads, { idempotencyKey: attemptId });
    return await settle(await verifyDispatchPayloads(freshPayloads, verificationOptions), response);
  } catch (error) {
    if (!erpRequestStarted) {
      const results = [];
      const flags = [{ code: error.code === 'POSTING_RULE_BLOCKED' ? 'posting_rule_blocked' : 'posting_preflight_failed',
        severity: error.status === 409 ? 'block' : 'technical', reason: String(error.message || error).slice(0, 1000) }];
      for (const line of claimed) results.push(await transition(db, line, {
        processingState: error.status === 409 ? 'REVIEW_REQUIRED' : 'ERROR', flags,
        attemptId: null, writePayloads: null, writeIntentAt: null, lastTechnicalError: flags[0].reason,
      }, { actor: actorValue(actor), outcome: error.status === 409 ? 'REVIEW_REQUIRED' : 'ERROR', flags,
        message: 'Posting preflight refused the dispatch before any ERP request; unsent intent released.', resolved: false }));
      return results;
    }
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
  if (line.deliveryWrite) return verifyDeliveryReconciliation(db, line, actorValue(actor), deliveryIo());
  if (line.nonJobWrite && ['POSTING', 'VERIFICATION_REQUIRED', 'REVIEW_REQUIRED'].includes(line.processingState))
    return verifyNonJob(db, line, actorValue(actor), nonJobIo());
  if (line.processingState === 'VERIFICATION_REQUIRED' && line.pairedWrite) {
    const document = await db.collection('dispatch_documents').findOne({ companyKey: line.companyKey, voucherGuid: line.voucherGuid });
    if (new Date(document?.writeLock?.expiresAt || 0) > new Date()) throw Object.assign(Error('An invoice write is still in progress.'), { status: 409 });
    return (await verifyPairedInvoice(db, [line], actor, pairedIo(db, actor)))[0];
  }
  if (!['POSTING', 'VERIFICATION_REQUIRED'].includes(line.processingState)) {
    throw Object.assign(new Error('Only a pending or uncertain ERP write can be verified. Source-change holds require reconciliation.'), { status: 409 });
  }
  if (!line.attemptId || !Array.isArray(line.writePayloads) || !line.writePayloads.length) throw Object.assign(new Error("This row has no ERP write attempt to verify."), { status: 409 });
  const document = await db.collection('dispatch_documents').findOne({ companyKey: line.companyKey, voucherGuid: line.voucherGuid }, { projection: { writeLock: 1 } });
  if (document?.writeLock && new Date(document.writeLock.expiresAt).getTime() > Date.now()) {
    throw Object.assign(new Error('A source or ERP write is still in progress for this voucher. Verify after its active lease is released.'), { status: 409 });
  }
  const verificationOptions = { requireItemMapping: line.writeVerificationOptions?.requireItemMapping === true, strictDocument: line.writeVerificationOptions?.strictDocument === true
    || Boolean(line.reportOnly) || line.syncMode === 'BACKFILL' };
  const attemptLines = await db.collection('dispatch_lines').find({ companyKey: line.companyKey, voucherGuid: line.voucherGuid, attemptId: line.attemptId }).sort({ sourceLineIndex: 1, _id: 1 }).toArray();
  const index = attemptLines.findIndex(row => String(row._id) === String(line._id));
  if (index < 0) throw Object.assign(new Error('The original write attempt changed; reconcile its voucher before verification.'), { status: 409 });
  const groups = attemptLines.map(row => row.writePayloads || []);
  const verification = await verifyDispatchPayloads(groups.flat(), verificationOptions);
  const allocation = allocateDispatchTransactions(groups, verification.verified || [], verificationOptions)[index];
  if (allocation.complete && !await manualDeliveryLinksVerified(line.manualLinkedDeliveryVerification))
    return transition(db, line, { processingState: 'VERIFICATION_REQUIRED', lastVerificationAt: new Date(),
      lastTechnicalError: 'Invoice quantity is not counted again, but the existing D/N ownership link is still unverified.',
    }, { actor: actorValue(actor), outcome: 'VERIFICATION_REQUIRED', attemptId: line.attemptId,
      message: 'The existing invoice/DN mapping remains pending verification; no resend occurred.', resolved: false });
  if (allocation.complete && line.manualItemVerification) {
    const balance = await readDispatchItemBalance(line.manualItemVerification);
    if (balance.dispatchedQty !== line.manualItemVerification.expected) {
      return transition(db, line, { processingState: 'VERIFICATION_REQUIRED', lastVerificationAt: new Date(),
        lastTechnicalError: 'ERP transaction exists, but the JOB item dispatched quantity has not been verified.',
      }, { actor: actorValue(actor), outcome: 'VERIFICATION_REQUIRED', attemptId: line.attemptId,
        message: 'JOB item quantity is still unverified. No duplicate resend occurred.', resolved: false });
    }
  }
  if (!allocation.complete) {
    return transition(db, line, {
      processingState: "VERIFICATION_REQUIRED",
      verificationMissing: allocation.missing,
      lastVerificationAt: new Date(),
    }, { actor: actorValue(actor), outcome: "VERIFICATION_REQUIRED", attemptId: line.attemptId, apiResponse: verification, message: "ERP verification did not find the transaction. The row remains locked; no resend occurred.", resolved: false });
  }
  line = await transition(db, line, {
    processingState: "POSTED",
    erpTransactions: allocation.matched,
    erpTransactionId: allocation.matched[0]?.id || null,
    verifiedAt: new Date(),
    lastTechnicalError: "",
    ...(line.manualSubmission ? { manualSubmission: { ...line.manualSubmission, status: 'POSTED', error: '' } } : {}),
  }, { actor: actorValue(actor), outcome: "POSTED", attemptId: line.attemptId, apiResponse: verification, transactionId: allocation.matched[0]?.id, message: "ERP transaction verified. No duplicate resend was made.", resolved: true });
  return line;
}

export async function saveDispatchOverride(db, id, { version, values = {}, quantitySplits = [], confirmQuantityException = false, confirmSourceReview = false, previousYearEntryId, sameCustomer, note = "", processWithUpload = false }, actor) {
  let line = await lineRecord(db, id);
  if (!line) throw Object.assign(new Error("Dispatch line not found."), { status: 404 });
  if (!OPEN_STATES.has(line.processingState)) throw Object.assign(new Error("This row is locked and cannot accept a new override."), { status: 409 });
  if (Number(version) !== Number(line.version || 0)) throw Object.assign(new Error("This row changed in another session. Refresh before saving the override."), { status: 409 });
  const activeWrite = await db.collection('dispatch_documents').findOne({ companyKey: line.companyKey, voucherGuid: line.voucherGuid,
    'writeLock.expiresAt': { $gt: new Date() } }, { projection: { _id: 1 } });
  if (activeWrite) throw Object.assign(Error('An ERP write is in progress for this voucher. Wait before changing its references.'), { status: 409 });
  if (Object.hasOwn(values, 'quantity')) {
    if (typeof values.quantity !== 'number' || !Number.isFinite(values.quantity) || values.quantity <= 0) throw Object.assign(Error('Enter a physical dispatch quantity greater than zero.'), { status: 400 });
    if (line.attemptId || line.erpTransactionId) throw Object.assign(Error('Verify the existing ERP write before changing quantity. A posted quantity needs reconciliation.'), { status: 409 });
  }
  if (Object.hasOwn(values, 'partyName')) throw Object.assign(Error('Use the same-customer confirmation to select an ERP buyer.'), { status: 400 });
  if (!Object.keys(values).length && !quantitySplits.length && !confirmQuantityException && !confirmSourceReview && !sameCustomer && previousYearEntryId === undefined) throw Object.assign(new Error("Enter a field correction, quantity split, or quantity confirmation before saving an override."), { status: 400 });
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
  if (previousYearEntryId !== null && line.overrides?.previousYearJob) override.previousYearJob = line.overrides.previousYearJob;
  if (previousYearEntryId) {
    if (line.attemptId || line.erpTransactionId) throw Object.assign(Error('Verify the existing ERP write before confirming another job.'), { status: 409 });
    const source = effectiveSource({ ...line, overrides: override });
    const entries = await findFmsEntries({ jobNo: source.jobReference, serialNumber: source.serialReference,
      voucherDate: source.voucherDate, includePreviousYears: true });
    override.previousYearJob = previousYearJobProof(source, entries, previousYearEntryId, actorValue(actor));
    resolveManualDispatchTarget(effectiveSource({ ...line, overrides: override }), entries);
  }
  if (line.overrides?.buyerConfirmation) override.buyerConfirmation = line.overrides.buyerConfirmation;
  if (sameCustomer) {
    if (actor?.type !== 'user' || !actor.userId || line.attemptId || line.erpTransactionId || quantitySplits.length)
      throw Object.assign(Error('Confirm the customer on an unposted, individual entry while signed in.'), { status: 409 });
    const source = effectiveSource({ ...line, overrides: { ...override, buyerConfirmation: undefined } });
    if (!/^\d+$/.test(String(source.jobReference || '')) || !/^\d+$/.test(String(source.serialReference || '')))
      throw Object.assign(Error('Check the JC and S.No before confirming the customer.'), { status: 409 });
    const [orders, entries] = await Promise.all([
      listDispatchOrders({ jobCardNo: source.jobReference }),
      findFmsEntries({ jobNo: source.jobReference, serialNumber: source.serialReference, voucherDate: source.voucherDate,
        includePreviousYears: Boolean(override.previousYearJob) }).then(entries => fmsEntriesForDispatchSource(entries, source)),
    ]);
    const order = orders.find(item => Number(item.id) === Number(sameCustomer.orderId)
      && Number(item.jobCardNo) === Number(source.jobReference) && item.partyName?.trim() === sameCustomer.partyName?.trim());
    const targets = entries.filter(item => Number(item.jobNo) === Number(source.jobReference) && Number(item.serialNumber) === Number(source.serialReference));
    if (!order || targets.length !== 1 || !matchingDispatchOrdersForFmsEntry(targets[0], [order], entries).length)
      throw Object.assign(Error('The ERP customer or JC/S.No allocation changed. Click Check ERP and confirm again.'), { status: 409 });
    override.values.orderId = Number(order.id);
    override.values.jobCardNo = String(source.jobReference);
    override.values.serialReference = String(source.serialReference);
    override.buyerConfirmation = { lineId: String(line._id), companyKey: line.companyKey, voucherGuid: line.voucherGuid,
      sourceAlterId: line.sourceAlterId, sourceFingerprint: line.sourceFingerprint, sourcePartyName: line.partyName,
      erpPartyName: order.partyName.trim(), orderId: Number(order.id), jobNo: String(source.jobReference),
      erpItemName: order.itemName, erpJobCardId: order.jobCardId, fmsItemId: targets[0].id,
      serialReference: String(source.serialReference), by: actorValue(actor), at: new Date() };
  }
  let sourceReviewApproval;
  if (confirmSourceReview) {
    if (actor?.type !== 'user' || !line.reviewHold) throw Object.assign(new Error('Source review confirmation requires an interactive reviewer and an active source hold.'), { status: 409 });
    if (line.attemptId) throw Object.assign(new Error('Verify the previous ERP write attempt before confirming source review.'), { status: 409 });
    if (String(note).trim().length < 10) throw Object.assign(new Error('Explain the source review in the note (at least 10 characters).'), { status: 400 });
    const issues = dispatchSourceIssues({ ...line, overrides: override, reviewHold: undefined });
    const normalize = value => String(value ?? '').replace(/_x000D_/gi, '').replace(/\s+/g, ' ').trim();
    const conflicts = (line.tallyJsonEvidence?.conflicts || line.tallyRecoEvidence?.conflicts || []).filter(item => normalize(item.existing) !== normalize(item.incoming));
    if (issues.length || conflicts.length) throw Object.assign(new Error(issues.length ? issues.map(item => item.reason).join(' ') : 'Source export differences still require reconciliation before source review can be confirmed.'), { status: 409 });
    sourceReviewApproval = { at: new Date(), actor: actorValue(actor), note: override.note, sourceVersion: line.version, importId: line.reviewHold.importId, hold: line.reviewHold };
  }
  const nextVersion = Number(line.version || 0) + 1;
  const result = await db.collection("dispatch_lines").updateOne(
    { _id: line._id, version: Number(line.version || 0) === 0 ? { $in: [null, 0] } : Number(line.version), processingState: { $in: [...OPEN_STATES] } },
    { $set: { overrides: override, processingState: "UNPROCESSED", version: nextVersion, updatedAt: new Date(), ...(sourceReviewApproval ? { sourceReviewApproval } : {}) }, $push: { overrideHistory: override }, ...(sourceReviewApproval ? { $unset: { reviewHold: '' } } : {}) },
  );
  if (!result.modifiedCount) throw Object.assign(new Error("This row changed in another session. Refresh before saving the override."), { status: 409 });
  line = { ...line, overrides: override, processingState: "UNPROCESSED", version: nextVersion, ...(sourceReviewApproval ? { sourceReviewApproval, reviewHold: undefined } : {}) };
  await appendDispatchAudit(db, line, { actor: actorValue(actor), outcome: "UNPROCESSED", message: sameCustomer
    ? `Reviewer confirmed the same customer: ${override.buyerConfirmation.sourcePartyName} -> ${override.buyerConfirmation.erpPartyName}, ERP order ${override.buyerConfirmation.orderId}. Original Tally buyer retained.`
    : previousYearEntryId ? `Reviewer confirmed previous-year job: JC ${override.previousYearJob.jobNo} / S.No ${override.previousYearJob.serialNumber}, ERP item ${override.previousYearJob.entryId}, dated ${override.previousYearJob.date}.`
    : sourceReviewApproval ? "Reviewer confirmed source details and saved corrections for read-only ERP recheck. No posting authorization was granted." : "Human override saved separately from immutable source fields.", resolved: false });
  line = await evaluateDispatchLine(db, line._id, { actor, autoPost: false });
  if (processWithUpload && !confirmSourceReview && line.processingState === "READY_TO_POST") return postDispatchLine(db, line._id, { actor, expectedVersion: line.version });
  return line;
}

export async function forceCloseDispatchLine(db, id, input, actor) {
  const line = await lineRecord(db, id);
  const closure = forceClosureDetails(line, input, actorValue(actor));
  const attemptId = randomUUID();
  const scope = { companyKey: line.companyKey, voucherGuid: line.voucherGuid };
  const locked = await db.collection('dispatch_documents').findOneAndUpdate({ ...scope,
    $or: [{ writeLock: { $exists: false } }, { 'writeLock.expiresAt': { $lt: new Date() } }] },
  { $set: { writeLock: { attemptId, expiresAt: new Date(Date.now() + 5 * 60_000) } } }, { returnDocument: 'after' });
  if (!locked) throw Object.assign(Error('This voucher is being processed. Refresh before closing it.'), { status: 409 });
  try {
    return await transition(db, line, { processingState: 'FORCE_CLOSED', forceClosure: closure },
      { actor: closure.by, outcome: 'FORCE_CLOSED', message: `Force closed with remarks: ${closure.comment}`, resolved: true });
  } finally {
    await db.collection('dispatch_documents').updateOne({ ...scope, 'writeLock.attemptId': attemptId }, { $unset: { writeLock: '' } });
  }
}

export async function rejectDispatchLine(db, id, { version, reason }, actor) {
  let line = await lineRecord(db, id);
  if (!line) throw Object.assign(new Error("Dispatch line not found."), { status: 404 });
  if (!OPEN_STATES.has(line.processingState) || line.attemptId) throw Object.assign(new Error("This row is locked and cannot be rejected."), { status: 409 });
  if (Number(version) !== Number(line.version || 0)) throw Object.assign(new Error("This row changed in another session. Refresh before rejecting it."), { status: 409 });
  line = await transition(db, line, { processingState: "REJECTED", rejection: { reason: String(reason || "").trim().slice(0, 1000), by: actorValue(actor), at: new Date() } }, { actor: actorValue(actor), outcome: "REJECTED", message: `Row rejected: ${String(reason || "No reason supplied").slice(0, 900)}`, resolved: true });
  return line;
}

export async function runDispatchMaintenance(db, { limit = 50, allowPost = true, scope = {}, evaluate = true } = {}) {
    const open = evaluate ? await db.collection("dispatch_lines").find({ ...scope, $or: [{ processingState: "UNPROCESSED" }, { processingState: "ERROR" }, { processingState: "REVIEW_REQUIRED", "flags.code": { $in: ["dn_referenced_never_written", "multi_chalan_dedup_gap"] } }, { processingState: "REVIEW_REQUIRED", "flags.code": { $in: ["missing_job_reference_on_invoice", "missing_dispatch_order"] }, suggestedMatch: { $exists: false } }], $and: [{ $or: [{ processingState: "UNPROCESSED" }, { evaluatedAt: { $exists: false } }, { evaluatedAt: { $lt: new Date(Date.now() - 5 * 60_000) } }] }], sourcePresent: true, voucherDate: { $gte: dispatchProgressFrom } }).sort({ voucherDate: 1, voucherNumber: 1, sourceLineIndex: 1, _id: 1 }).limit(limit).project({ _id: 1 }).toArray() : [];
  const verificationRows = await db.collection("dispatch_lines").find({ ...scope, processingState: { $in: ["POSTING", "VERIFICATION_REQUIRED"] } }).sort({ updatedAt: 1 }).limit(limit).project({ _id: 1 }).toArray();
  const processed = await processDispatchLines(db, open.map((item) => item._id), { actor: { type: "maintenance" }, autoPost: false, concurrency: 3 });
  const posted = [];
  if (allowPost && dispatchWritesEnabled()) {
    const ready = await db.collection("dispatch_lines").find({ ...scope, processingState: "READY_TO_POST", sourcePresent: true, reportOnly: false, syncMode: "LIVE", voucherDate: { $gte: dispatchProgressFrom } }).sort({ voucherDate: 1, voucherNumber: 1, sourceLineIndex: 1, _id: 1 }).limit(limit).project({ companyKey: 1, voucherGuid: 1 }).toArray();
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
