import { dispatchDocumentIdentity } from './dispatch-document-identity.mjs';
import { dispatchComponentAllocationIssue } from './dispatch-component-allocation.mjs';
import { applyDispatchValuePolicy, equalDispatchSnapshotNumber } from './dispatch-value-policy.mjs';
import { allocatePairedInvoiceValues } from './dispatch-invoice-billing.mjs';
import { dispatchPartyKey } from './dispatch-party-name.mjs';
import { matchingPostingRule, postingCapacity, postingPartyMatches, fmsPostingCapacity } from './dispatch-posting-rules.mjs';
import { fmsEntriesForDispatchSource } from './dispatch-fiscal-year.mjs';
const STOP_WORDS = new Set(["the", "and", "for", "with", "pvt", "ltd", "private", "limited", "printed", "sheets", "sheet", "nos", "pcs", "piece", "pieces"]);

export const DISPATCH_FLAG_REASONS = Object.freeze({
  missing_chalan: "ERP transaction identity is missing. Supply the invoice or delivery-note number.",
  missing_job_reference_on_invoice: "The source line has no JOB reference and was matched through a fallback rule.",
  ambiguous_split: "The source quantity could map to more than one ERP order and must be split explicitly.",
  multi_chalan: "More than one challan number appears on the source line.",
  multi_chalan_dedup_gap: "The ERP duplicate response could not be tied safely to this individual line.",
  qty_exceeds_pending: "The dispatch quantity exceeds the selected order's pending quantity.",
  qty_exceeds_order: "The dispatch quantity exceeds the selected order's total quantity.",
  sno_discrepancy_doc_vs_erp: "The printed S.No and JOB reference resolve to different ERP orders.",
  sno_reuse_different_dn: "The same S.No, job and quantity appear on another delivery document.",
  dn_invoice_qty_mismatch: "The invoice quantity differs from its linked delivery-note quantity.",
  chalan_date_mismatch: "The same challan appears with a materially different dispatch date.",
  missing_dispatch_order: "No verified ERP item could be resolved for this source line. Check the JC, S.No, buyer and product; a dispatch order is not required.",
  item_written_under_different_dn: "The same physical item appears to have been written under another delivery note.",
  dn_referenced_never_written: "The invoice references a delivery note that is not present in the ERP dispatch ledger.",
  write_409_unclassified: "The ERP rejected the write as a conflict, but no matching transaction could be verified.",
  confirmed_override_written: "A human-confirmed override was used for this dispatch entry.",
  source_cancelled: "The source voucher is cancelled in Tally and cannot be posted automatically.",
  source_optional: "The source voucher is optional/draft in Tally and cannot be posted automatically.",
  source_changed_after_post: "The Tally source changed after an ERP transaction had already been recorded.",
  integration_not_configured: "The Dispatch ERP integration is not configured on the hosted server.",
  unsupported_write_contract: "The configured ERP write contract cannot safely represent this multi-line dispatch.",
});

export function normalizeDispatchText(value) {
  return String(value ?? "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLocaleLowerCase("en-IN")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

export function splitChallanNumbers(value) {
  return String(value || "").split(/\s*[,;]+\s*/).map((item) => item.trim()).filter(Boolean);
}

function tokens(value) {
  // Tally's stock category PRINTED TAGS and ERP's product TAG <name> use
  // the same unit noun. Keep the product words (and all identity/quantity
  // checks) authoritative instead of losing a match on this plural alone.
  return normalizeDispatchText(value).split(" ").map((token) => token === "tags" ? "tag" : token)
    .filter((token) => token.length >= 2 && !STOP_WORDS.has(token));
}

function positiveNumber(value) {
  const number = Number(String(value ?? "").replaceAll(",", "").match(/-?\d+(?:\.\d+)?/)?.[0]);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function integerReference(value) {
  const match = String(value || "").match(/\d+/);
  return match ? Number(match[0]) : null;
}

function sameNumber(left, right) {
  const a = positiveNumber(left);
  const b = positiveNumber(right);
  return a !== null && b !== null && Math.abs(a - b) < 0.000001;
}

export function clientMatches(left, right) {
  // A singular/plural book noun is a spelling variation in publisher names;
  // retain every brand/location word rather than doing fuzzy name matching.
  const partyText = value => normalizeDispatchText(dispatchPartyKey(value)).split(' ').map(word => word === 'books' ? 'book' : word).join(' ');
  const a = partyText(left);
  const b = partyText(right);
  if (!a || !b) return false;
  if (a === b || a.startsWith(`${b} `) || b.startsWith(`${a} `)) return true;
  const aWords = a.split(" ");
  const bWords = b.split(" ");
  const shorter = aWords.length <= bWords.length ? aWords : bWords;
  const longer = aWords.length <= bWords.length ? bWords : aWords;
  return shorter.every((word) => longer.includes(word));
}

function sourceTitleLines(source) {
  return [source.itemName, source.learnedProductName, ...String(source.description || '').split(/\r?\n/)]
    .map(normalizeDispatchText).filter(Boolean);
}

function itemScore(source, order) {
  const evidence = normalizeDispatchText([source.itemName, source.description, source.learnedProductName, source.poNumber, source.lotReference, source.rawText].filter(Boolean).join(" "));
  const evidenceTokens = new Set(tokens(evidence));
  const orderTokens = tokens(order.itemName);
  const overlap = orderTokens.filter((token) => evidenceTokens.has(token)).length;
  const overlapScore = orderTokens.length ? (overlap / orderTokens.length) * 35 : 0;
  const exactItemCode = order.itemCode && evidence.includes(normalizeDispatchText(order.itemCode));
  const exactPo = source.poNumber && order.poNo && normalizeDispatchText(source.poNumber) === normalizeDispatchText(order.poNo);
  const client = clientMatches(source.partyName, order.partyName);
  const descriptionMatch = orderTokens.length >= 2 && overlap === orderTokens.length;
  return overlapScore + (descriptionMatch ? 25 : 0) + (exactItemCode ? 100 : 0) + (exactPo ? 55 : 0) + (client ? 12 : 0);
}

function reliableAutomaticOrder(source, orders) {
  const evidence = new Set(tokens([source.itemName, source.description, source.learnedProductName, source.rawText].filter(Boolean).join(' ')));
  const titles = sourceTitleLines(source);
  const matches = orders.filter(order => {
    if (!clientMatches(source.partyName, order.partyName)) return false;
    const pending = Number(String(order.pendingQty ?? '').replaceAll(',', ''));
    if (order.pendingQty == null || String(order.pendingQty).trim() === '' || !Number.isFinite(pending) || pending < positiveNumber(source.quantity)
      || !positiveNumber(order.jobCardNo) || order.id == null) return false;
    const product = tokens(order.itemName);
    const specificProduct = product.length >= 2 && product.every(word => evidence.has(word));
    const exactTitle = specificProduct && titles.includes(normalizeDispatchText(order.itemName));
    const exactPo = specificProduct && source.poNumber && order.poNo && normalizeDispatchText(source.poNumber) === normalizeDispatchText(order.poNo);
    const code = normalizeDispatchText(order.itemCode);
    const exactCode = code && normalizeDispatchText([source.itemName, source.description, source.rawText].filter(Boolean).join(' ')).split(' ').includes(code);
    return exactTitle || exactPo || exactCode;
  });
  return matches.length === 1 ? matches[0] : null;
}

function uniqueOrders(orders) {
  const seen = new Set();
  return (orders || []).filter((order) => {
    const key = String(order?.id ?? `${order?.jobCardNo}:${normalizeDispatchText(order?.itemName)}:${normalizeDispatchText(order?.poNo)}`);
    if (!order || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function sourceSerials(source) {
  if (Object.hasOwn(source.overrides?.values || {}, 'serialReference')) {
    const corrected = integerReference(source.overrides.values.serialReference);
    return corrected ? [corrected] : [];
  }
  const raw = [source.serialReference, source.description, source.rawText].filter(Boolean).join(" ");
  const matches = [...raw.matchAll(/(?:S\.?\s*NO\.?|SERIAL)\s*[:#-]?\s*(\d+)/gi)].map((match) => Number(match[1]));
  const direct = integerReference(source.serialReference);
  if (direct) matches.push(direct);
  return [...new Set(matches.filter(Number.isFinite))];
}

function orderMatchesFmsEntry(order, entry) {
  if (Number(order.jobCardNo) !== Number(entry.jobNo)) return false;
  if (normalizeDispatchText(order.itemName) !== normalizeDispatchText(entry.itemName)) return false;
  if (order.jobCardId != null && entry.jobCardId != null && Number(order.jobCardId) !== Number(entry.jobCardId)) return false;
  const leftPo = String(order.poNo || '').split(/[,;]/).map(normalizeDispatchText).filter(Boolean);
  const rightPo = String(entry.poNumber || '').split(/[,;]/).map(normalizeDispatchText).filter(Boolean);
  return !leftPo.length || !rightPo.length || leftPo.some(po => rightPo.includes(po));
}

function serialOrderScope(source, orders, entries) {
  const serial = sourceSerials(source)[0] || integerReference(source.serialReference);
  const job = integerReference(source.jobCardNo || source.jobReference);
  const selected = serial && entries.filter(entry => Number(entry.serialNumber) === serial && (!job || Number(entry.jobNo) === job));
  if (!selected || selected.length !== 1) return { orders };
  const target = selected[0];
  const siblings = entries.filter(entry => Number(entry.jobNo) === Number(target.jobNo)
    && normalizeDispatchText(entry.itemName) === normalizeDispatchText(target.itemName)
    && (entry.jobCardId == null || target.jobCardId == null || Number(entry.jobCardId) === Number(target.jobCardId)));
  const quantities = new Set(siblings.map(entry => positiveNumber(entry.qty)).filter(Boolean));
  if (quantities.size < 2 || !positiveNumber(target.qty)) return { orders };
  // Equal product names on one JC can represent different S.No/PO allocations.
  // Neither a JOB-only fallback nor a manual order choice may select a sibling.
  const matches = orders.filter(order => orderMatchesFmsEntry(order, target) && sameNumber(order.orderQty, target.qty));
  return { orders: matches, target, rejected: orders.filter(order => !matches.includes(order)) };
}

// Share the posting allocation checks with the read-only JC/S.No picker.
export function matchingDispatchOrdersForFmsEntry(target, orders, entries) {
  const scope = serialOrderScope({ jobReference: target.jobNo, serialReference: target.serialNumber }, uniqueOrders(orders), entries);
  return scope.orders.filter(order => orderMatchesFmsEntry(order, target)
    && clientMatches(order.partyName, target.partyName));
}

export function fmsDispatchAllocation(source, entries, orders = []) {
  const job = integerReference(source.jobCardNo || source.jobReference), serials = sourceSerials(source);
  if (!job || serials.length !== 1 || !positiveNumber(source.quantity) || determineDispatchType(source) === 'Material Return') return null;
  entries = fmsEntriesForDispatchSource(entries, source);
  const targets = entries.filter(entry => Number(entry.jobNo) === job && Number(entry.serialNumber) === serials[0]);
  if (targets.length !== 1) return null;
  // FY + JC + S.No select the ERP identity. Source labels are retained for
  // audit, but do not override the selected ERP customer or product.
  const target = targets[0], title = normalizeDispatchText(target.itemName);
  const legacyPreviousYear = target.jobCardId == null && Boolean(source.overrides?.previousYearJob);
  const orderQty = Number(String(target.qty ?? '').replaceAll(',', ''));
  if (!Number.isSafeInteger(Number(target.id)) || Number(target.id) <= 0 || (!legacyPreviousYear && (!Number.isSafeInteger(Number(target.jobCardId)) || Number(target.jobCardId) <= 0))
    || !Number.isFinite(orderQty) || orderQty <= 0 || !title || !String(target.partyName || '').trim()) return null;
  // A verified invoice family can use its fresh FMS allocation when ERP has
  // auto-created a zero-quantity placeholder order. Counted history still
  // governs capacity; never turn that placeholder into an excess override.
  const family = source.linkedInvoiceMatch;
  const verifiedFamily = family?.sourceFingerprint && family.sourceFingerprint === source.sourceFingerprint
    && Number(family.jobCardNo) === job && Number(family.serialReference) === serials[0];
  // Every positive/conflicting or unknown order retains its normal checks.
  if (orders.some(order => Number(order.jobCardNo) === job && normalizeDispatchText(order.itemName) === title
    && clientMatches(order.partyName, target.partyName)
    && (order.jobCardId == null || Number(order.jobCardId) === Number(target.jobCardId))
    && !(verifiedFamily && order.orderQty != null && String(order.orderQty).trim() !== '' && Number(order.orderQty) === 0))) return null;
  const sharedProduct = entries.filter(entry => Number(entry.jobCardId) === Number(target.jobCardId)
    && normalizeDispatchText(entry.itemName) === title).length > 1;
  const allocation = { id: Number(target.id), jobNo: job, jobCardId: target.jobCardId == null ? null : Number(target.jobCardId), serialNumber: serials[0],
    ...(legacyPreviousYear ? { legacyPreviousYear: true } : {}),
    itemName: target.itemName, partyName: target.partyName, qty: orderQty, sharedProduct };
  return { jobCardNo: job, jobCardId: allocation.jobCardId, itemName: target.itemName,
    partyName: target.partyName,
    poNo: target.poNumber || source.poNumber || '', itemCode: target.itemCode || '', unit: source.unit || '',
    orderQty: allocation.qty, pendingQty: allocation.qty, _fmsAllocation: allocation };
}

// Recognize an existing invoice line even when its saved challan/party differs.
// This is conflict evidence only: it cannot authorize posting or mark it done.
export function existingInvoiceIdentityConflict(source, orders, entries, transactions) {
  if (!['Invoice', 'Only for Invoice'].includes(determineDispatchType(source))) return null;
  entries = fmsEntriesForDispatchSource(entries, source);
  const job = integerReference(source.jobCardNo || source.jobReference);
  const serials = sourceSerials(source);
  if (!job || serials.length !== 1) return null;
  const targets = entries.filter(entry => Number(entry.jobNo) === job && Number(entry.serialNumber) === serials[0]);
  if (targets.length !== 1) return null;
  const target = targets[0];
  const title = normalizeDispatchText(target.itemName);
  if (target.jobCardId == null || !title || !sourceTitleLines(source).some(line => ` ${line} `.includes(` ${title} `))) return null;
  const scoped = matchingDispatchOrdersForFmsEntry(target, orders, entries);
  const identity = dispatchDocumentIdentity(source);
  // An invoice number may contain multiple products. Report a conflicting
  // line only when its exact invoice, JC, buyer and quantity identify one
  // candidate and no correctly allocated line exists for this FMS item.
  const invoiceLines = transactions.filter(tx => tx.id != null && identity.invoiceNo
    && normalizeDispatchText(tx.invoiceNo) === normalizeDispatchText(identity.invoiceNo)
    && Number(tx.jobCardNo) === job && sameNumber(tx.dispatchQty, source.quantity)
    && postingPartyMatches(source.partyName, tx.partyName));
  const sameItem = tx => normalizeDispatchText(tx.itemName) === normalizeDispatchText(target.itemName)
    && Number(tx.jobCardId) === Number(target.jobCardId);
  if (invoiceLines.length === 1 && !invoiceLines.some(sameItem)) {
    const transaction = invoiceLines[0];
    return { transaction, differences: [
      `Source product ${target.itemName}; ERP product ${transaction.itemName || 'missing'}.`,
      `Verified FMS job card ID ${target.jobCardId}; ERP job card ID ${transaction.jobCardId ?? 'missing'}.`,
      `Source date ${source.voucherDate}; ERP date ${transaction.dispatchDate || 'missing'}.`,
      `Source challan ${identity.transactionKey}; ERP challan ${transaction.challanNo || 'missing'}.`,
    ] };
  }
  const candidates = transactions.filter(tx => tx.id != null && identity.invoiceNo
    && normalizeDispatchText(tx.invoiceNo) === normalizeDispatchText(identity.invoiceNo)
    && Number(tx.jobCardNo) === job && Number(tx.jobCardId) === Number(target.jobCardId)
    && sameNumber(tx.dispatchQty, source.quantity)
    && normalizeDispatchText(tx.itemName) === normalizeDispatchText(target.itemName)
    && scoped.some(order => String(order.id) === String(tx.dispatchOrderId)));
  if (candidates.length !== 1) return null;
  const transaction = candidates[0], differences = [];
  if (identity.explicitTransactionKey && normalizeDispatchText(identity.transactionKey) !== normalizeDispatchText(transaction.challanNo))
    differences.push(`Source challan ${identity.transactionKey}; ERP challan ${transaction.challanNo || 'missing'}.`);
  if (!clientMatches(source.partyName, transaction.partyName))
    differences.push(`Source buyer ${source.partyName || 'missing'}; ERP party ${transaction.partyName || 'missing'}.`);
  return differences.length ? { transaction, differences,
    sameAllocation: postingPartyMatches(source.partyName, target.partyName) && postingPartyMatches(transaction.partyName, target.partyName) } : null;
}

function makeFlag(code, severity = "block", detail = "") {
  return { code, severity, reason: detail || DISPATCH_FLAG_REASONS[code] || code };
}

function determineDispatchType(source) {
  if (source.dispatchType) return source.dispatchType;
  const type = normalizeDispatchText(source.voucherTypeName);
  if (type.includes("delivery") || type === "dn") return "Delivery Note";
  if (type.includes("return")) return "Material Return";
  if ((source.linkedDnNos || "").trim()) return "Only for Invoice";
  return "Invoice";
}

function exactTransactionMatch(transaction, payload) {
  if (!transaction) return false;
  if (payload.invoiceNo && normalizeDispatchText(transaction.invoiceNo) !== normalizeDispatchText(payload.invoiceNo)) return false;
  if (payload.dnNo && normalizeDispatchText(transaction.dnNo) !== normalizeDispatchText(payload.dnNo)) return false;
  if (transaction.partyName && payload.partyName && !clientMatches(transaction.partyName, payload.partyName)) return false;
  return normalizeDispatchText(transaction.challanNo) === normalizeDispatchText(payload.challanNo)
    && String(transaction.jobCardNo || "") === String(payload.jobCardNo || "")
    && normalizeDispatchText(transaction.itemName) === normalizeDispatchText(payload.itemName)
    && sameNumber(transaction.dispatchQty, payload.dispatchQty);
}

// Exact document identity and physical line evidence do not depend on finding
// a currently open dispatch order, or on an incorrectly entered ERP date.
export function recordedDispatchForSource(source, transactions, { recoverMissingChallan = false } = {}) {
  if (determineDispatchType(source) !== 'Invoice' && determineDispatchType(source) !== 'Only for Invoice') return null;
  const invoice = normalizeDispatchText(source.voucherNumber);
  const challan = normalizeDispatchText(source.challanNo);
  if (!invoice || (!challan && !recoverMissingChallan) || !positiveNumber(source.quantity)) return null;
  const serials = sourceSerials(source);
  if (serials.length > 1) return null;
  const evidence = new Set(tokens([source.itemName, source.description, source.rawText].filter(Boolean).join(' ')));
  const matches = transactions.filter(transaction => {
    if (transaction.dispatchType === 'Delivery Note') return false;
    if (source.invoiceBilling?.jobValue != null && Number(transaction.jobValue) !== Number(source.invoiceBilling.jobValue)) return false;
    if (normalizeDispatchText(transaction.invoiceNo) !== invoice || !normalizeDispatchText(transaction.challanNo)
      || (challan && normalizeDispatchText(transaction.challanNo) !== challan) || !sameNumber(transaction.dispatchQty, source.quantity)) return false;
    const partyMismatch = source.partyName && transaction.partyName && !clientMatches(source.partyName, transaction.partyName);
    if (source.orderId && String(transaction.dispatchOrderId || '') !== String(source.orderId)) return false;
    const job = integerReference(source.jobCardNo || source.jobReference);
    if (job && Number(transaction.jobCardNo) !== job) return false;
    // Explicit serials must still be verified through FMS/order matching.
    if (serials.length && String(transaction.serialNumber || transaction.serialReference || '') !== String(serials[0])) return false;
    const itemTokens = tokens(transaction.itemName);
    // A differing party label needs a specific product identity, not a generic
    // PRINTED BOX line. Invoice + FY + exact quantity + unique product evidence
    // identifies an existing write even when its party/date metadata is wrong.
    if (partyMismatch && (itemTokens.length < 2 || !itemTokens.every(token => evidence.has(token)))) return false;
    return normalizeDispatchText(source.itemName) === normalizeDispatchText(transaction.itemName)
      || (itemTokens.length >= 2 && itemTokens.every(token => evidence.has(token)));
  });
  return matches.length === 1 ? matches[0] : null;
}

// Saved invoice evidence is checked before today's FMS and pending balances.
// This path only recognizes a unique existing write; it never creates payloads
// or changes source references to make a new dispatch eligible.
function recordedInvoiceAllocation(source, orders, entries, transactions) {
  const type = determineDispatchType(source);
  if (!['Invoice', 'Only for Invoice'].includes(type)) return null;
  const identity = dispatchDocumentIdentity(source);
  const job = integerReference(source.jobCardNo || source.jobReference);
  if (!identity.invoiceNo || !positiveNumber(source.quantity) || !source.partyName || !source.voucherDate) return null;
  const references = splitChallanNumbers(source.linkedDnNos).map(normalizeDispatchText);
  const matches = transactions.filter(tx => {
    const title = normalizeDispatchText(tx.itemName);
    const specific = title.split(' ').some(word => /\p{L}/u.test(word) && !GENERIC_DELIVERY_WORDS.has(word) && !STOP_WORDS.has(word));
    if (tx.id == null || !['Invoice', 'Only for Invoice'].includes(tx.dispatchType) || !tx.challanNo
      || normalizeDispatchText(tx.invoiceNo) !== normalizeDispatchText(identity.invoiceNo)
      || String(tx.dispatchDate || '').slice(0, 10) !== String(source.voucherDate).slice(0, 10)
      || !(Number(tx.jobCardNo) > 0) || (job && Number(tx.jobCardNo) !== job) || !clientMatches(source.partyName, tx.partyName)
      || !sameNumber(tx.dispatchQty, source.quantity) || !specific
      || !sourceTitleLines(source).some(line => ` ${line} `.includes(` ${title} `))
      || (source.orderId && String(source.orderId) !== String(tx.dispatchOrderId))) return false;
    if (type === 'Invoice' && (tx.dispatchType !== 'Invoice' || !sameNumber(tx.effectiveQty ?? tx.dispatchQty, source.quantity))) return false;
    if (type === 'Only for Invoice' && (references.length !== 1 || references[0] !== normalizeDispatchText(tx.dnNo)
      || (tx.dispatchType === 'Only for Invoice' && Number(tx.effectiveQty) !== 0))) return false;
    // Where fresh allocation evidence is available, it must agree. Missing or
    // changed FMS serials do not invalidate a fully identified historical write.
    if (orders.length && !orders.some(order => String(order.id) === String(tx.dispatchOrderId)
      && Number(order.jobCardNo) === Number(tx.jobCardNo) && normalizeDispatchText(order.itemName) === title
      && (order.jobCardId == null || Number(order.jobCardId) === Number(tx.jobCardId)))) return false;
    return true;
  });
  if (matches.length !== 1) return null;
  const tx = matches[0];
  const allocations = entries.filter(entry => Number(entry.jobNo) === Number(tx.jobCardNo)
    && Number(entry.jobCardId) === Number(tx.jobCardId) && normalizeDispatchText(entry.itemName) === normalizeDispatchText(tx.itemName));
  return { transaction: tx, serialNumber: tx.serialNumber || tx.serialReference || (allocations.length === 1 ? allocations[0].serialNumber : null) };
}

const GENERIC_DELIVERY_WORDS = new Set(['book', 'books', 'box', 'boxes', 'sheet', 'sheets', 'card', 'cards',
  'shade', 'printed', 'material', 'tag', 'tags', 'label', 'labels', 'ctp', 'old', 'new']);

function deliveryProductMatches(source, transaction) {
  // Use the printed title only; packing quantities cannot supply a missing
  // grade/edition number. Preserve single-digit numbers in both titles.
  const words = value => normalizeDispatchText(value).split(' ').filter(word => word && !STOP_WORDS.has(word));
  const product = words(transaction.itemName);
  const titles = [source.itemName, String(source.description || '').split(/\r?\n/)[0]];
  return product.length >= 2 && titles.some(title => {
    const printed = words(title);
    const branded = printed.some(word => /\p{L}/u.test(word) && !GENERIC_DELIVERY_WORDS.has(word));
    const extraDimensions = product.filter(word => !printed.includes(word));
    return branded && printed.every(word => product.includes(word)) && (product.every(word => printed.includes(word))
      || (printed.length >= 3 && printed.every(word => product.includes(word))
        && extraDimensions.length > 0 && extraDimensions.every(word => /^\d+(?:mm|cm|gsm|micron)$/.test(word))));
  });
}

function deliveryTransactionMatchesSource(source, transaction) {
  if (determineDispatchType(source) !== 'Delivery Note' || transaction.id == null) return false;
  const identity = dispatchDocumentIdentity(source);
  if (!identity.dnNo
    || !source.voucherDate || !source.partyName) return false;
  if (normalizeDispatchText(transaction.dnNo) !== normalizeDispatchText(identity.dnNo)
    || (identity.explicitTransactionKey && normalizeDispatchText(transaction.challanNo) !== normalizeDispatchText(identity.transactionKey))
    || String(transaction.dispatchDate || '').slice(0, 10) !== String(source.voucherDate).slice(0, 10)
    || !sameNumber(transaction.dispatchQty, source.quantity)
    || !clientMatches(source.partyName, transaction.partyName)) return false;
  const job = integerReference(source.jobCardNo || source.jobReference);
  if (job && Number(transaction.jobCardNo) !== job) return false;
  if (source.orderId && String(transaction.dispatchOrderId || '') !== String(source.orderId)) return false;
  const serials = sourceSerials(source);
  if (serials.length > 1 || (serials.length && String(transaction.serialNumber || transaction.serialReference || '') !== String(serials[0]))) return false;
  return deliveryProductMatches(source, transaction);
}

export function recordedDeliveryForSource(source, transactions, siblingSources) {
  // A source/ERP allocation must be unique in both directions. Requiring the
  // caller's sibling context prevents one ERP row satisfying two source lines.
  if (!Array.isArray(siblingSources)) return null;
  const matches = transactions.filter(transaction => deliveryTransactionMatchesSource(source, transaction));
  if (matches.length !== 1 || siblingSources.some(other => deliveryTransactionMatchesSource(other, matches[0]))) return null;
  return matches[0];
}

export function dispatchMatchSuggestion(source, matchedOrders, jobEntries = []) {
  if (matchedOrders.length !== 1 || (source.jobReference && source.serialReference)) return null;
  const order = matchedOrders[0];
  if (!Number.isSafeInteger(Number(order.jobCardNo)) || Number(order.jobCardNo) <= 0) return null;
  const entries = jobEntries.filter(entry => orderMatchesFmsEntry(order, entry));
  const serials = [...new Set(entries.map(entry => String(entry.serialNumber || '')).filter(Boolean))];
  return { jobCardNo: Number(order.jobCardNo), orderId: order.id,
    serialReference: serials.length === 1 ? serials[0] : '',
    reason: 'Matching ERP dispatch order and FMS entry' };
}

function buildPayload(source, order, quantity) {
  const dispatchType = determineDispatchType(source);
  const voucherNumber = String(source.voucherNumber || "").trim();
  const identity = dispatchDocumentIdentity(source);
  return applyDispatchValuePolicy({
    challanNo: identity.transactionKey,
    dispatchDate: source.voucherDate,
    dispatchQty: String(quantity),
    effectiveQty: dispatchType === 'Only for Invoice' ? '0' : String(quantity),
    itemName: String(order.itemName || "").trim(),
    partyName: String(order.partyName || source.partyName || "").trim(),
    dispatchType,
    jobCardNo: Number(order.jobCardNo),
    jobCardId: order.jobCardId == null ? undefined : Number(order.jobCardId),
    dispatchOrderId: order.id == null ? undefined : Number(order.id),
    ...(order._fmsAllocation ? { _fmsAllocation: order._fmsAllocation } : {}),
    ...(order._fmsAllocation?.legacyPreviousYear ? { serialNumber: String(order._fmsAllocation.serialNumber) } : {}),
    invoiceNo: dispatchType === "Invoice" || dispatchType === "Only for Invoice" ? identity.invoiceNo : "",
    dnNo: dispatchType === "Delivery Note" ? identity.dnNo : "",
    linkedDnNos: dispatchType === "Only for Invoice" ? String(source.linkedDnNos || "").trim() : "",
    poNo: String(order.poNo || source.poNumber || "").trim(),
    itemCode: String(order.itemCode || "").trim(),
    unit: String(order.unit || source.unit || "").trim(),
    orderQty: String(order.orderQty || ""),
    rate: String(source.rate ?? "").split('/')[0].trim(),
    ...(dispatchType === 'Only for Invoice' ? {
      ...(source.invoiceBilling?.jobValue ? { jobValue: String(source.invoiceBilling.jobValue) } : {}) } : {}),
    remarks: `Tally ${source.voucherTypeName || "voucher"} ${voucherNumber}; source line ${Number(source.sourceLineIndex || 0) + 1}`,
    isAdhoc: false,
    isBillable: dispatchType !== "Delivery Note",
  });
}

export function evaluateDispatchRules({ source, orders = [], jobEntries = [], transactions = [], localConflicts = [], overrides = {}, missingJobInvoiceMode = "review", linkedDnQuantityVerified = false, strictDocument = false, siblingSources = null, postingRules = [] }) {
  const componentIssue = dispatchComponentAllocationIssue(source);
  if (componentIssue) return { outcome: 'REVIEW_REQUIRED', ruleResult: 'independent_source_components',
    flags: [{ code: componentIssue.code, severity: 'block', reason: componentIssue.reason }],
    payloads: [], matchedOrders: [], duplicate: false };
  const effective = { ...source, ...(overrides.values || {}) };
  const identityJob = integerReference(effective.jobCardNo || effective.jobReference), identitySerials = sourceSerials(effective);
  const scopedEntries = fmsEntriesForDispatchSource(jobEntries, effective);
  const savedInvoice = !overrides.quantitySplits?.length
    ? recordedInvoiceAllocation(effective, orders, scopedEntries, transactions) : null;
  if (savedInvoice) {
    const tx = savedInvoice.transaction;
    const flags = identitySerials.length && (!savedInvoice.serialNumber || String(identitySerials[0]) !== String(savedInvoice.serialNumber)) ? [makeFlag('recorded_invoice_serial_discrepancy', 'visibility',
      `Invoice ${dispatchDocumentIdentity(effective).invoiceNo} is already saved in ERP transaction #${tx.id}. Source S.No ${identitySerials[0]}; ERP S.No ${savedInvoice.serialNumber || 'not stored'}. Invoice, date, buyer, product, quantity and any supplied JOB match. Source references are retained; do not dispatch again.`)] : [];
    if (normalizeDispatchText(dispatchDocumentIdentity(effective).transactionKey) !== normalizeDispatchText(tx.challanNo))
      flags.push(makeFlag('existing_challan_number_difference', 'visibility',
        `Source challan ${dispatchDocumentIdentity(effective).transactionKey}; saved ERP challan ${tx.challanNo}. The existing invoice allocation is verified; no new dispatch is needed.`));
    const expectedRate = positiveNumber(effective.rate);
    const expectedValue = positiveNumber(effective.invoiceBilling?.jobValue ?? effective.amount);
    if ((!positiveNumber(tx.rate) && !positiveNumber(tx.jobValue))
      || (expectedRate && Math.abs(expectedRate - (positiveNumber(tx.rate) || 0)) > 0.0001)
      || (expectedValue && Math.abs(expectedValue - (positiveNumber(tx.jobValue) || 0)) > 0.01))
      flags.push(makeFlag('recorded_invoice_billing_discrepancy', 'visibility',
        `Physical dispatch is already saved in ERP transaction #${tx.id}; its invoice rate or amount is missing or different. Review billing on that existing transaction without creating another dispatch.`));
    return { outcome: 'ALREADY_RECORDED', ruleResult: 'existing_verified_invoice_allocation',
      flags, payloads: [], matchedOrders: [], duplicate: true, existingTransaction: tx };
  }
  if (identityJob && identitySerials.length === 1 && jobEntries.length) {
    const targets = scopedEntries.filter(entry => Number(entry.jobNo) === identityJob && Number(entry.serialNumber) === identitySerials[0]);
    if (targets.length !== 1) return { outcome: 'REVIEW_REQUIRED', ruleResult: 'fms_identity_unresolved',
      flags: [makeFlag(targets.length ? 'ambiguous_split' : 'sno_discrepancy_doc_vs_erp', 'block',
        `Financial year / JC ${identityJob} / S.No ${identitySerials[0]} must identify exactly one ERP FMS item; found ${targets.length}.`)],
      payloads: [], matchedOrders: [], duplicate: false };
  }
  jobEntries = scopedEntries;
  const identityAllocation = fmsDispatchAllocation(effective, jobEntries, []);
  if (identityAllocation) {
    // FMS and its dispatch order can retain different customer labels. Once
    // the exact FMS allocation selects one order, use that order's identity
    // for posting/capacity instead of rechecking the FMS label as a source buyer.
    const target = jobEntries.find(entry => Number(entry.id) === identityAllocation._fmsAllocation.id);
    const identityOrders = matchingDispatchOrdersForFmsEntry(target, orders, jobEntries);
    effective.partyName = identityOrders.length === 1 ? identityOrders[0].partyName : identityAllocation.partyName;
    effective.itemName = identityAllocation.itemName;
    effective.itemCode = identityAllocation.itemCode;
  }
  const recorded = overrides.quantitySplits?.length ? null : recordedDispatchForSource(effective, transactions, { recoverMissingChallan: true })
    || recordedDeliveryForSource(effective, transactions, siblingSources);
  if (recorded) {
    const partyMismatch = recorded.partyName && effective.partyName && !postingPartyMatches(recorded.partyName, effective.partyName);
    const dateMismatch = recorded.dispatchDate && String(recorded.dispatchDate).slice(0, 10) !== String(effective.voucherDate).slice(0, 10);
    const delivery = determineDispatchType(effective) === 'Delivery Note';
    return { outcome: partyMismatch ? 'REVIEW_REQUIRED' : 'ALREADY_RECORDED', ruleResult: delivery ? 'existing_delivery_challan_quantity' : 'existing_invoice_challan_quantity',
      flags: [...(dateMismatch ? [makeFlag('chalan_date_mismatch', 'visibility', 'Existing ERP dispatch has a different date; invoice, challan, item and quantity are already recorded.')] : []),
        ...(partyMismatch ? [makeFlag('party_name_mismatch', 'block', `Existing ERP party is ${recorded.partyName}; invoice party is ${effective.partyName}. Reconcile the existing transaction; no posting rule can authorize a wrong-party match.`)] : [])],
      payloads: delivery ? [{ ...buildPayload(effective, { ...recorded, id: recorded.dispatchOrderId }, effective.quantity), challanNo: recorded.challanNo,
        // Preserve the verified ERP value; older transactions may omit it.
        effectiveQty: recorded.effectiveQty }] : [],
      matchedOrders: [], duplicate: true, existingTransaction: recorded };
  }
  const identityConflict = existingInvoiceIdentityConflict(effective, orders, jobEntries, transactions);
  if (identityConflict?.sameAllocation && !overrides.quantitySplits?.length
    && (!effective.orderId || String(effective.orderId) === String(identityConflict.transaction.dispatchOrderId))
    && postingPartyMatches(effective.partyName, identityConflict.transaction.partyName)) {
    const tx = identityConflict.transaction;
    const expectedRate = positiveNumber(effective.rate);
    const expectedValue = positiveNumber(effective.invoiceBilling?.jobValue ?? effective.amount);
    const rate = positiveNumber(tx.rate), value = positiveNumber(tx.jobValue);
    const billingMissing = (!rate && !value) || (expectedRate && (!rate || Math.abs(expectedRate - rate) > 0.0001))
      || (expectedValue && (!value || Math.abs(expectedValue - value) > 0.01));
    const references = splitChallanNumbers(effective.linkedDnNos).map(normalizeDispatchText);
    const correctDn = !references.length || (references.length === 1 && references[0] === normalizeDispatchText(tx.dnNo));
    const correctDate = String(tx.dispatchDate || '').slice(0, 10) === String(effective.voucherDate || '').slice(0, 10);
    const invoiceType = determineDispatchType(effective) === 'Only for Invoice'
      ? ['Invoice', 'Only for Invoice'].includes(tx.dispatchType)
      : tx.dispatchType === 'Invoice' && sameNumber(tx.effectiveQty ?? tx.dispatchQty, effective.quantity);
    if (correctDate && correctDn && invoiceType) {
      if (billingMissing) return { outcome: 'ALREADY_RECORDED', ruleResult: 'existing_verified_fms_invoice',
        flags: [makeFlag('recorded_invoice_billing_discrepancy', 'visibility',
          `Dispatch already saved in ERP: ${effective.quantity} units, invoice ${effective.voucherNumber}${tx.dnNo ? `, DN ${tx.dnNo}` : ''}. The invoice rate or amount is missing or different in ERP. Check billing on the existing entry; do not dispatch again.`)],
        payloads: [], matchedOrders: [], duplicate: true, existingTransaction: tx };
      return { outcome: 'ALREADY_RECORDED', ruleResult: 'existing_verified_fms_invoice',
        flags: [makeFlag('existing_challan_number_difference', 'visibility',
          `Already saved in ERP. Invoice, buyer, product, quantity and billing match. Tally challan ${effective.challanNo}; ERP challan ${tx.challanNo}. No new dispatch was sent.`)],
        payloads: [], matchedOrders: [], duplicate: true, existingTransaction: tx };
    }
  }
  if (identityConflict) return { outcome: 'REVIEW_REQUIRED', ruleResult: 'existing_invoice_identity_conflict',
    flags: [makeFlag('existing_invoice_identity_conflict', 'block',
      `Invoice ${effective.voucherNumber}, JOB ${effective.jobReference || effective.jobCardNo} / S.No ${effective.serialReference}, quantity ${effective.quantity} already has ERP transaction #${identityConflict.transaction.id}${identityConflict.transaction.dnNo ? ` / DN ${identityConflict.transaction.dnNo}` : ''}. ${identityConflict.differences.join(' ')} Verify and reconcile the existing record; do not create another physical dispatch.`)],
    payloads: [], matchedOrders: [], duplicate: false, identityConflict };
  const flags = [];
  if (effective.overrides?.previousYearJob) {
    jobEntries = fmsEntriesForDispatchSource(jobEntries, effective);
    if (jobEntries.length !== 1) return { outcome: 'REVIEW_REQUIRED', ruleResult: 'previous_year_job_changed',
      flags: [makeFlag('previous_year_job_changed', 'block', 'The confirmed previous-year ERP item or source changed. Check the JC/S.No and confirm the previous-year job again.')],
      payloads: [], matchedOrders: [], duplicate: false };
  }
  const scope = serialOrderScope(effective, uniqueOrders(orders), jobEntries);
  const candidates = scope.orders;
  const fmsAllocation = !overrides.values?.orderId && !overrides.quantitySplits?.length ? fmsDispatchAllocation(effective, jobEntries, orders) : null;
  if (scope.target && !candidates.length && !fmsAllocation) flags.push(makeFlag('missing_dispatch_order', 'block',
    `ERP FMS confirms JOB ${scope.target.jobNo} / S.No ${scope.target.serialNumber}: order quantity ${scope.target.qty}. No dispatch order matches that allocation. Existing orders ${scope.rejected.map(order => `#${order.id} (${order.orderQty})`).join(', ') || 'none'} cannot be substituted for this S.No.`));
  const serials = sourceSerials(effective);
  const jobReference = integerReference(effective.jobCardNo || effective.jobReference);
  const jobFmsEntries = jobReference ? jobEntries.filter(entry => Number(entry.jobNo) === jobReference) : [];
  if (serials.length === 1 && jobFmsEntries.length && !jobFmsEntries.some(entry => Number(entry.serialNumber) === serials[0])) {
    flags.push(makeFlag('sno_discrepancy_doc_vs_erp', 'block',
      `Cannot post due to an S.No mismatch: JC ${jobReference} / S.No ${serials[0]} does not match the ERP FMS items for this JC. Please correct it here and recheck.`));
  }
  const sourceQuantity = positiveNumber(effective.quantity);
  const overrideSplits = Array.isArray(overrides.quantitySplits) ? overrides.quantitySplits : [];
  let ruleResult = "unmatched";
  let matchedOrders = [];
  let automaticMatch = null;

  const identity = dispatchDocumentIdentity(effective);
  if (!identity.transactionKey) flags.push(makeFlag("missing_chalan"));
  if (!identity.documentNumber) flags.push(makeFlag('missing_document_number', 'block', 'ERP requires the invoice number or delivery-note number for this document type.'));
  if (determineDispatchType(effective) === 'Invoice' && transactions.some(tx => tx.dispatchType === 'Delivery Note'
    && normalizeDispatchText(tx.invoiceNo) === normalizeDispatchText(identity.invoiceNo)))
    flags.push(makeFlag('invoice_delivery_link_required', 'block', 'ERP already has delivery notes linked to this invoice. Verify their allocation before posting billing; physical quantity must not be added again.'));
  if (splitChallanNumbers(effective.challanNo).length > 1) flags.push(makeFlag("multi_chalan", "visibility"));
  if (!sourceQuantity) flags.push(makeFlag("missing_dispatch_order", "block", "The source quantity is missing or not greater than zero."));
  if (serials.length > 1 && !overrideSplits.length) flags.push(makeFlag("ambiguous_split"));

  if (overrideSplits.length) {
    const requested = overrideSplits.map((split) => ({ order: candidates.find((order) => String(order.id) === String(split.orderId)), quantity: positiveNumber(split.quantity) }));
    const complete = requested.every((item) => item.order && item.quantity);
    const total = requested.reduce((sum, item) => sum + (item.quantity || 0), 0);
    if (!complete || !sourceQuantity || Math.abs(total - sourceQuantity) > 0.000001) {
      flags.push(makeFlag("ambiguous_split", "block", `Split quantities must resolve to ERP orders and total ${sourceQuantity || "the printed quantity"}.`));
    } else {
      matchedOrders = requested;
      ruleResult = "human_quantity_split";
    }
  } else if (overrides.values?.orderId) {
    const selected = candidates.find((order) => String(order.id) === String(overrides.values.orderId));
    if (selected && jobReference && Number(selected.jobCardNo) !== jobReference) {
      flags.push(makeFlag("sno_discrepancy_doc_vs_erp", "block", "The selected ERP order belongs to a different job card than the confirmed JOB reference."));
    } else if (selected && sourceQuantity) {
      matchedOrders = [{ order: selected, quantity: sourceQuantity }];
      ruleResult = "human_order_override";
    } else flags.push(makeFlag("missing_dispatch_order", "block", "The selected ERP order no longer exists."));
  } else {
    if (fmsAllocation && sourceQuantity) {
      matchedOrders = [{ order: fmsAllocation, quantity: sourceQuantity }];
      ruleResult = 'verified_fms_without_dispatch_order';
      automaticMatch = { jobCardNo: fmsAllocation.jobCardNo, fmsItemId: fmsAllocation._fmsAllocation.id,
        serialNumber: fmsAllocation._fmsAllocation.serialNumber, itemName: fmsAllocation.itemName, orderQty: fmsAllocation.orderQty,
        reason: 'Unique financial year + JC + S.No identifies the ERP customer and product. A dispatch order is not required.' };
    }
    const serial = serials[0] || integerReference(effective.serialReference);
    const serialEntries = serial ? jobEntries.filter((entry) => Number(entry.serialNumber) === serial) : [];
    const bySerial = candidates.filter((order) => serialEntries.some((entry) => orderMatchesFmsEntry(order, entry)));
    const byJob = jobReference ? candidates.filter((order) => Number(order.jobCardNo) === jobReference) : [];

    if (serial && jobReference && !matchedOrders.length) {
      const exact = bySerial.filter((order) => Number(order.jobCardNo) === jobReference);
      if (exact.length === 1) {
        matchedOrders = [{ order: exact[0], quantity: sourceQuantity }];
        ruleResult = "exact_sno_and_job";
      } else if (exact.length > 1) {
        flags.push(makeFlag("ambiguous_split", "block", "The S.No and JOB resolve to multiple ERP order lines. Confirm the quantity split across those orders."));
        ruleResult = "exact_sno_and_job_ambiguous";
      } else if (bySerial.length === 1 && byJob.length && !byJob.some((order) => String(order.id) === String(bySerial[0].id))) {
        flags.push(makeFlag("sno_discrepancy_doc_vs_erp"));
      }
    }
    const anchoredConflict = flags.some((flag) => ["sno_discrepancy_doc_vs_erp", "ambiguous_split"].includes(flag.code));
    if (!matchedOrders.length && !anchoredConflict && bySerial.length === 1) {
      matchedOrders = [{ order: bySerial[0], quantity: sourceQuantity }];
      ruleResult = "sno_alone";
    }
    if (!matchedOrders.length && !anchoredConflict && byJob.length) {
      if (byJob.length === 1) {
        matchedOrders = [{ order: byJob[0], quantity: sourceQuantity }];
        ruleResult = "job_alone";
      } else {
        // Product grades such as History 6 and History 7 have identical fuzzy
        // word tokens. An exact printed title line preserves the grade, size
        // and edition and can resolve one order within the explicit JOB only.
        const titles = sourceTitleLines(effective);
        const generic = new Set(['box', 'boxes', 'book', 'books', 'material', 'materials', 'job']);
        const exact = byJob.filter(order => titles.includes(normalizeDispatchText(order.itemName))
          && tokens(order.itemName).some(token => !generic.has(token) && /\p{L}/u.test(token)));
        const ranked = byJob.map((order) => ({ order, score: itemScore(effective, order) })).sort((a, b) => b.score - a.score);
        if (exact.length === 1 || (ranked[0]?.score >= 20 && (!ranked[1] || ranked[0].score - ranked[1].score >= 8))) {
          matchedOrders = [{ order: exact.length === 1 ? exact[0] : ranked[0].order, quantity: sourceQuantity }];
          ruleResult = "job_with_item_disambiguation";
        }
      }
    }
    if (!matchedOrders.length && !anchoredConflict && effective.lotReference) {
      const lot = normalizeDispatchText(effective.lotReference);
      const lotMatches = candidates.filter((order) => normalizeDispatchText([order.lotReference, order.poNo, order.itemName].join(" ")).split(" ").includes(lot));
      if (lotMatches.length === 1) {
        matchedOrders = [{ order: lotMatches[0], quantity: sourceQuantity }];
        ruleResult = "lot_number";
      }
    }
    if (!matchedOrders.length && !anchoredConflict && !jobReference && !serials.length
      && missingJobInvoiceMode === 'automatic') {
      // Packing/ISBN text on later lines must not hide a complete printed
      // product title. Exact title identity also preserves one-digit grades
      // that the broad similarity score intentionally does not use.
      const reliable = reliableAutomaticOrder(effective, candidates);
      if (reliable) {
        matchedOrders = [{ order: reliable, quantity: sourceQuantity }];
        ruleResult = 'exact_product_client';
      }
    }
    if (!matchedOrders.length && !anchoredConflict && candidates.length) {
      const ranked = candidates.map((order) => ({ order, score: itemScore(effective, order) })).sort((a, b) => b.score - a.score);
      if (ranked[0]?.score >= 55 && (!ranked[1] || ranked[0].score - ranked[1].score >= 10)) {
        matchedOrders = [{ order: ranked[0].order, quantity: sourceQuantity }];
        ruleResult = "description_itemcode_po";
      }
    }
    if (!matchedOrders.length && !anchoredConflict) {
      const clientCandidates = candidates.filter((order) => clientMatches(effective.partyName, order.partyName));
      if (clientCandidates.length === 1) {
        matchedOrders = [{ order: clientCandidates[0], quantity: sourceQuantity }];
        ruleResult = "tolerant_client_name";
      }
    }
  }

  if (!matchedOrders.length && !flags.some((flag) => ["missing_dispatch_order", "ambiguous_split"].includes(flag.code))) flags.push(makeFlag("missing_dispatch_order"));
  if (jobReference && matchedOrders.some(match => Number(match.order.jobCardNo) !== jobReference)
    && !flags.some(flag => flag.code === 'sno_discrepancy_doc_vs_erp')) {
    flags.push(makeFlag('sno_discrepancy_doc_vs_erp', 'block', 'The resolved ERP order belongs to a different job than the explicit Tally JOB reference.'));
  }

  if (!jobReference && matchedOrders.length && ["Invoice", "Only for Invoice"].includes(determineDispatchType(effective))) {
    const reliable = missingJobInvoiceMode === 'automatic' && !serials.length && !overrideSplits.length && matchedOrders.length === 1
      && reliableAutomaticOrder(effective, candidates);
    if (reliable && String(reliable.id) === String(matchedOrders[0].order.id)) {
      automaticMatch = { jobCardNo: reliable.jobCardNo, orderId: reliable.id, reason: 'Unique ERP order confirmed by client and exact product title, PO/product evidence or item code.' };
    }
    const severity = missingJobInvoiceMode === "visibility" || serials.length || automaticMatch ? "visibility" : "block";
    flags.push(makeFlag("missing_job_reference_on_invoice", severity));
  }
  if ((overrides.values && Object.keys(overrides.values).length) || overrideSplits.length || overrides.confirmQuantityException) flags.push(makeFlag("confirmed_override_written", "visibility"));

  const postingRuleAudit = [];
  for (const match of matchedOrders) {
    const confirmedBuyer = effective.overrides?.buyerConfirmation;
    if (confirmedBuyer && effective.partyName === confirmedBuyer.erpPartyName
      && String(match.order.id) === String(confirmedBuyer.orderId)) {
      const targets = jobEntries.filter(entry => Number(entry.jobNo) === Number(confirmedBuyer.jobNo)
        && Number(entry.serialNumber) === Number(confirmedBuyer.serialReference)
        && String(entry.id) === String(confirmedBuyer.fmsItemId));
      if (match.order.itemName !== confirmedBuyer.erpItemName || String(match.order.jobCardId ?? '') !== String(confirmedBuyer.erpJobCardId ?? '')
        || targets.length !== 1 || !matchingDispatchOrdersForFmsEntry(targets[0], [match.order], jobEntries).length) {
        flags.push(makeFlag('buyer_confirmation_changed', 'block', 'The ERP item changed after customer confirmation. Check ERP and confirm the customer again.'));
        continue;
      }
    }
    if (match.order._fmsAllocation) {
      if (!(linkedDnQuantityVerified && determineDispatchType(effective) === 'Only for Invoice')) {
        try { postingRuleAudit.push(fmsPostingCapacity(effective, match.order._fmsAllocation, match.quantity, postingRules, transactions, overrides)); }
        catch (error) { flags.push(makeFlag('qty_exceeds_order', 'block', error.message)); }
      }
      continue;
    }
    // Suggestions may accept a longer buyer label; readiness must use the
    // same exact/approved buyer mapping enforced immediately before posting.
    if (!postingPartyMatches(effective.partyName, match.order.partyName)) {
      flags.push(makeFlag('party_name_mismatch', 'block',
        `Buyer name needs checking. Tally: "${effective.partyName || 'missing'}". ERP: "${match.order.partyName || 'missing'}". Confirm the customer mapping before saving.`));
      automaticMatch = null;
      continue;
    }
    if (!(linkedDnQuantityVerified && determineDispatchType(effective) === 'Only for Invoice') && (overrides.confirmQuantityException || matchingPostingRule(postingRules, effective, match.order))) {
      try { postingRuleAudit.push(postingCapacity(effective, match.order, match.quantity, postingRules, transactions, overrides)); }
      catch (error) { flags.push(makeFlag('qty_exceeds_order', 'block', error.message)); }
      if (!overrides.confirmQuantityException) continue;
    }
    const pendingValue = String(match.order.pendingQty ?? '').replaceAll(',', '').trim();
    const pending = pendingValue !== '' && Number.isFinite(Number(pendingValue)) && Number(pendingValue) >= 0 ? Number(pendingValue) : positiveNumber(match.order.pendingQty);
    const ordered = positiveNumber(match.order.orderQty);
    const quantitySeverity = overrides.confirmQuantityException ? "visibility" : "block";
    if (!(linkedDnQuantityVerified && determineDispatchType(effective) === 'Only for Invoice') && ordered !== null && match.quantity > ordered) flags.push(makeFlag("qty_exceeds_order", quantitySeverity));
    if (!(linkedDnQuantityVerified && determineDispatchType(effective) === 'Only for Invoice') && pending !== null && match.quantity > pending) flags.push(makeFlag("qty_exceeds_pending", quantitySeverity, `Dispatch quantity ${match.quantity} exceeds pending quantity ${pending} on ERP order ${match.order.id}.`));
  }

  if (localConflicts.some((conflict) => conflict.kind === "SNO_REUSE")) flags.push(makeFlag("sno_reuse_different_dn"));
  if (localConflicts.some((conflict) => conflict.kind === "ITEM_DIFFERENT_DN")) flags.push(makeFlag("item_written_under_different_dn"));
  if (localConflicts.some((conflict) => conflict.kind === "CHALLAN_DATE_HARD")) flags.push(makeFlag("chalan_date_mismatch"));
  if (localConflicts.some((conflict) => conflict.kind === "CHALLAN_DATE_SOFT")) flags.push(makeFlag("chalan_date_mismatch", "visibility", "The same challan appears one day apart; verify when convenient."));
  if (localConflicts.some((conflict) => conflict.kind === "DN_MISSING")) flags.push(makeFlag("dn_referenced_never_written"));
  if (localConflicts.some((conflict) => conflict.kind === "DN_PENDING")) flags.push(makeFlag("dn_referenced_never_written", "block", "The referenced DN is present in Tally but has not yet been verified in the ERP."));
  const dnQuantityConflict = localConflicts.find(conflict => conflict.kind === 'DN_QTY_MISMATCH');
  if (dnQuantityConflict) flags.push(makeFlag('dn_invoice_qty_mismatch', 'block', dnQuantityConflict.dnQty != null && dnQuantityConflict.invoiceQty != null
    ? `Delivery note ${dnQuantityConflict.reference} is recorded in ERP with ${dnQuantityConflict.dnQty} units for this item; the invoice has ${dnQuantityConflict.invoiceQty}. Reconcile the linked deliveries and invoice allocation before billing.`
    : 'The referenced DN exists in ERP, but its product/quantity cannot be reconciled to this invoice item. Review the allocation before billing.'));
  if (localConflicts.some((conflict) => conflict.kind === "MULTI_CHALLAN_PARTIAL")) flags.push(makeFlag("multi_chalan_dedup_gap"));

  const payloads = matchedOrders.filter((match) => match.order && match.quantity).map((match) => buildPayload(effective, match.order, match.quantity));
  const invoicePayloads = payloads.filter(payload => ['Invoice', 'Only for Invoice'].includes(payload.dispatchType));
  const hasInvoiceAmount = effective.amount != null && String(effective.amount).trim() !== '';
  if (invoicePayloads.length && (hasInvoiceAmount || effective.invoiceBilling?.jobValue != null
    || invoicePayloads.some(payload => String(payload.rate || '').trim()))) {
    try {
      const charges = effective.invoiceBilling?.packingValue != null ? [{ amount: effective.invoiceBilling.packingValue }] : [];
      const values = allocatePairedInvoiceValues([{ ...effective, amount: hasInvoiceAmount ? effective.amount : undefined, proposedPayloads: invoicePayloads }], { charges });
      for (const payload of invoicePayloads) payload.jobValue = values.get(payload);
    } catch (error) { flags.push(makeFlag('invoice_value_mismatch', 'block', error.message)); }
  }
  const mappedParties = [...new Set(payloads.filter(payload => payload.partyName !== source.partyName
    && (identityAllocation || postingPartyMatches(payload.partyName, source.partyName))).map(payload => payload.partyName))];
  if (mappedParties.length) flags.push(makeFlag('erp_party_name_mapped', 'visibility',
    `Buyer name mapped to ERP: ${source.partyName} -> ${mappedParties.join('; ')}. Original Tally buyer retained.`));
  for (const payload of payloads) payload.isAdhoc = postingRuleAudit.some(audit => (payload._fmsAllocation
    ? audit.fmsItemId === payload._fmsAllocation.id : String(audit.orderId) === String(payload.dispatchOrderId)) && audit.isAdhoc);
  const usedTransactions = new Set();
  const duplicate = payloads.length && payloads.every(payload => {
    const index = transactions.findIndex((transaction, index) => {
      const identity = transaction.id == null ? `row:${index}` : `id:${transaction.id}`;
      if (usedTransactions.has(identity) || !transactionMatchesPayload(transaction, payload, { strictDocument })) return false;
      if (/delivery|^dn$/i.test(effective.voucherTypeName || '') && (siblingSources || []).some(other => deliveryTransactionMatchesSource(other, transaction))) return false;
      return true;
    });
    if (index < 0) return false;
    usedTransactions.add(transactions[index].id == null ? `row:${index}` : `id:${transactions[index].id}`);
    return true;
  });
  if (duplicate) return { outcome: "ALREADY_RECORDED", ruleResult, flags, payloads, matchedOrders: matchedOrders.map((match) => match.order), duplicate: true };

  const blocking = flags.some((flag) => flag.severity === "block");
  return {
    outcome: blocking || !payloads.length ? "REVIEW_REQUIRED" : "READY_TO_POST",
    ruleResult,
    flags,
    payloads,
    matchedOrders: matchedOrders.map((match) => match.order),
    duplicate: false,
    automaticMatch,
    postingRuleAudit,
    serialAllocation: scope.target ? { jobNo: scope.target.jobNo, serialNumber: scope.target.serialNumber,
      fmsId: scope.target.id, orderQty: scope.target.qty, itemName: scope.target.itemName,
      excludedOrders: scope.rejected.map(order => ({ id: order.id, orderQty: order.orderQty, pendingQty: order.pendingQty })) } : null,
  };
}

export function transactionMatchesPayload(transaction, payload, { strictDocument = false, requireItemMapping = false } = {}) {
  if (!exactTransactionMatch(transaction, payload)) return false;
  if (requireItemMapping) {
    if (payload.jobCardId != null && Number(transaction.jobCardId) !== Number(payload.jobCardId)) return false;
    if (payload.dispatchOrderId != null && Number(transaction.dispatchOrderId) !== Number(payload.dispatchOrderId)) return false;
    if (payload.isAdhoc === false && transaction.isAdhoc !== false) return false;
  }
  if (payload.effectiveQty != null && !equalDispatchSnapshotNumber('effectiveQty', transaction.effectiveQty, payload.effectiveQty)) return false;
  if (payload.jobValue != null && !equalDispatchSnapshotNumber('jobValue', transaction.jobValue, payload.jobValue)) return false;
  if (payload.rate != null && String(payload.rate).trim() !== '' && !equalDispatchSnapshotNumber('rate', transaction.rate, payload.rate)) return false;
  if (!strictDocument) return true;
  if (payload.dispatchType === 'Only for Invoice' && (transaction.dispatchType !== 'Only for Invoice'
    || Number(transaction.effectiveQty) !== 0
    || (payload.jobValue != null && Number(transaction.jobValue) !== Number(payload.jobValue)))) return false;
  if (payload.partyName && (!transaction.partyName || !clientMatches(transaction.partyName, payload.partyName))) return false;
  for (const field of ['invoiceNo', 'dnNo']) {
    if (payload[field] && normalizeDispatchText(transaction[field]) !== normalizeDispatchText(payload[field])) return false;
  }
  return !payload.dispatchDate || String(transaction.dispatchDate || '').slice(0, 10) === String(payload.dispatchDate).slice(0, 10);
}

// Reserve each ERP transaction once across all lines of one write attempt.
export function allocateDispatchTransactions(groups, transactions, options = {}) {
  const used = new Set();
  return groups.map(payloads => {
    const matched = [], missing = [];
    for (const payload of payloads) {
      const index = transactions.findIndex((transaction, index) => !used.has(transaction.id == null ? `row:${index}` : `id:${transaction.id}`)
        && transactionMatchesPayload(transaction, payload, options));
      if (index < 0) missing.push(payload);
      else {
        used.add(transactions[index].id == null ? `row:${index}` : `id:${transactions[index].id}`);
        matched.push(transactions[index]);
      }
    }
    return { matched, missing, complete: missing.length === 0 };
  });
}

export function transactionsCoveredByPayloads(transactions, payloads) {
  return transactions.length > 0 && transactions.every((transaction) =>
    payloads.some((payload) => transactionMatchesPayload(transaction, payload)));
}
