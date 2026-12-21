import { dispatchDocumentIdentity } from './dispatch-document-identity.mjs';
import { dispatchPartyKey } from './dispatch-party-name.mjs';
import { fiscalStart } from './dispatch-fiscal-year.mjs';
import { allocatePairedInvoiceValues } from './dispatch-invoice-billing.mjs';

export const deliveryText = value => String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toUpperCase();
export const deliveryReferences = value => [...new Set(String(value || '').split(/[,;\s]+/).map(deliveryText).filter(Boolean))];
const numeric = value => value == null || String(value).trim() === '' ? NaN : Number(String(value).replaceAll(',', ''));
const equal = (a, b) => Number.isFinite(numeric(a)) && Number.isFinite(numeric(b)) && Math.abs(numeric(a) - numeric(b)) < 0.000001;
const validId = value => Number.isSafeInteger(Number(value)) && Number(value) > 0;
const date = value => String(value || '').slice(0, 10);
export const deliverySnapshotFields = ['id', 'challanNo', 'dispatchDate', 'dispatchType', 'partyName', 'itemName', 'itemCode',
  'jobCardNo', 'jobCardId', 'dispatchOrderId', 'serialNumber', 'isAdhoc', 'isBillable', 'dispatchQty', 'effectiveQty',
  'invoiceNo', 'dnNo', 'linkedDnNos', 'rate', 'jobValue', 'unit'];
export const deliverySnapshot = tx => Object.fromEntries(deliverySnapshotFields.map(key => [key, tx[key] ?? null]));
export function sameDeliverySnapshot(actual, expected) {
  if (!actual || !validId(actual.id)) return false;
  return deliverySnapshotFields.every(key => {
    const a = actual[key] ?? null, b = expected[key] ?? null;
    if (['dispatchQty', 'effectiveQty', 'rate', 'jobValue'].includes(key) && a != null && b != null) return equal(a, b);
    if (key === 'dispatchDate') return date(a) === date(b);
    return a === b || a != null && b != null && String(a) === String(b);
  });
}

// An ERP transaction key is not a delivery identity. Reuse a physical delivery
// by exact buyer/product/production allocation and its business DN or challan.
// Invoice and DN rates need not agree; prices never identify a delivery.
function scopedTransactions(source, transactions, nonJob) {
  return transactions.filter(tx => Boolean(dispatchPartyKey(source.partyName))
    && dispatchPartyKey(source.partyName) === dispatchPartyKey(tx.partyName)
    && [source.itemName, String(source.description || '').split(/\r?\n/)[0]].some(name => name && deliveryText(name) === deliveryText(tx.itemName))
    && (!source.itemCode || !tx.itemCode || deliveryText(source.itemCode) === deliveryText(tx.itemCode))
    && (nonJob ? tx.isAdhoc === true && numeric(tx.jobCardNo) === 0 && tx.jobCardId == null && tx.dispatchOrderId == null
      : Number(tx.jobCardNo) === Number(source.jobReference))
    && (!source.serialReference || tx.serialNumber == null || String(source.serialReference) === String(tx.serialNumber)));
}
export function planDeliveryReconciliation(source, transactions, { nonJob = false } = {}) {
  const identity = dispatchDocumentIdentity(source), references = deliveryReferences(source.linkedDnNos);
  if (/return/i.test(source.voucherTypeName || '') || (!nonJob && !/^[1-9]\d*$/.test(String(source.jobReference || '')))) return null;
  if (!identity.delivery && references.length > 1) return planMultipleDeliveries(source, transactions, nonJob);
  const scoped = scopedTransactions(source, transactions, nonJob);
  const matchesReference = tx => {
    const dn = deliveryText(tx.dnNo), linked = deliveryReferences(tx.linkedDnNos), challans = deliveryReferences(tx.challanNo);
    if (identity.delivery) return dn === deliveryText(identity.dnNo)
      || identity.explicitTransactionKey && challans.includes(deliveryText(identity.transactionKey));
    return references.length ? references.some(ref => dn === ref || linked.includes(ref) || challans.includes(ref))
      : identity.explicitTransactionKey && challans.includes(deliveryText(identity.transactionKey));
  };
  let candidates = scoped.filter(tx => matchesReference(tx) && ['Delivery Note', 'Invoice'].includes(tx.dispatchType));
  if (!candidates.length) return null;
  const matchedDns = new Set(candidates.map(tx => deliveryText(tx.dnNo)).filter(Boolean));
  candidates = scoped.filter(tx => ['Delivery Note', 'Invoice'].includes(tx.dispatchType)
    && (candidates.includes(tx) || matchedDns.has(deliveryText(tx.dnNo))));
  const issues = [], block = reason => issues.push({ code: 'delivery_identity_review', severity: 'block', reason });
  if (candidates.length !== 1) block('Several ERP physical entries identify this delivery. Reconcile the existing entries; do not create another dispatch.');
  const physical = candidates[0];
  if (!validId(physical.id) || !(numeric(source.quantity) > 0) || !equal(physical.dispatchQty, source.quantity)
    || !equal(physical.effectiveQty, physical.dispatchQty))
    block('The existing delivery quantity is different, missing or already inconsistent. No additional physical entry is allowed.');
  const sourceDate = String(source.voucherDate || '');
  const physicalDate = date(physical.dispatchDate), physicalYear = fiscalStart(physicalDate);
  const qualifiedPriorDn = !identity.delivery && references.length === 1
    && references[0] === deliveryText(physical.dnNo) && physicalYear != null
    && new RegExp(`(?:^|/)(?:${physicalYear}|${String(physicalYear).slice(-2)})-${String(physicalYear + 1).slice(-2)}$`).test(deliveryText(physical.dnNo));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(sourceDate) || !Number.isFinite(Date.parse(sourceDate))
    || new Date(sourceDate).toISOString().slice(0, 10) !== sourceDate
    || !/^\d{4}-\d{2}-\d{2}$/.test(physicalDate) || !Number.isFinite(Date.parse(physicalDate))
    || new Date(physicalDate).toISOString().slice(0, 10) !== physicalDate
    || fiscalStart(sourceDate) !== physicalYear && !qualifiedPriorDn
    || !identity.delivery && date(physical.dispatchDate) > sourceDate)
    block('The delivery date/year does not agree with this document. Verify the original delivery before linking.');
  if (source.unit && physical.unit && deliveryText(source.unit) !== deliveryText(physical.unit))
    block('Invoice and delivery units differ. Confirm the physical quantity/unit before linking.');
  if (identity.delivery && physical.dnNo && deliveryText(physical.dnNo) !== deliveryText(identity.dnNo))
    block('This challan already belongs to a different delivery-note number. Review its identity without adding quantity.');
  const amount = source.invoiceBilling?.jobValue ?? source.amount;
  const rate = source.rate == null || String(source.rate).trim() === '' ? null : String(source.rate).split('/')[0].trim();
  const owner = deliveryText(physical.invoiceNo);
  if (!identity.delivery && transactions.some(tx => identity.invoiceNo && deliveryText(tx.invoiceNo) === deliveryText(identity.invoiceNo)
    && dispatchPartyKey(tx.partyName) !== dispatchPartyKey(source.partyName)))
    block('This invoice number already belongs to another ERP buyer. Reconcile that document before adding billing.');
  const invoices = scoped.filter(tx => ['Invoice', 'Only for Invoice'].includes(tx.dispatchType)
    && deliveryText(tx.invoiceNo) === deliveryText(identity.invoiceNo) && identity.invoiceNo);
  if (!identity.delivery && scoped.some(tx => tx.dispatchType === 'Only for Invoice' && tx.invoiceNo
    && deliveryText(tx.invoiceNo) !== deliveryText(identity.invoiceNo)
    && (tx.linkedDnIds?.map(String).includes(String(physical.id))
      || [tx.dnNo, ...deliveryReferences(tx.linkedDnNos)].some(ref => ref && [physical.dnNo, physical.challanNo].some(key => key && deliveryText(key) === deliveryText(ref))))))
    block('Another invoice already bills this delivery, even though its D/N ownership field is missing. Reconcile that invoice; do not bill twice.');
  let existingBilling = null;
  if (!identity.delivery) {
    if (!identity.invoiceNo || (owner && owner !== deliveryText(identity.invoiceNo)))
      block('This delivery is already billed to another invoice. Do not bill or dispatch it again.');
    if (invoices.length > 1) block('This invoice already has multiple ERP billing entries. Reconcile them before proceeding.');
    existingBilling = invoices.length === 1 ? invoices[0] : null;
    if (existingBilling && String(existingBilling.id) !== String(physical.id)
      && (existingBilling.dispatchType !== 'Only for Invoice' || !equal(existingBilling.effectiveQty, 0)
        || !equal(existingBilling.dispatchQty, source.quantity)
        || ![existingBilling.dnNo, ...deliveryReferences(existingBilling.linkedDnNos)].some(ref =>
          deliveryText(ref) === deliveryText(physical.dnNo) || deliveryText(ref) === deliveryText(physical.challanNo))))
      block('The invoice exists against another or unverified delivery. Reconcile its existing billing instead of creating another entry.');
    const billing = existingBilling || (owner ? physical : null);
    if (billing && (amount != null && !equal(billing.jobValue, amount) || rate != null && !equal(billing.rate, rate)))
      block('The existing invoice rate or billing value differs. Review the recorded invoice; do not bill again.');
    if (rate != null && (!Number.isFinite(numeric(rate)) || numeric(rate) < 0)) block('A valid source invoice rate is required.');
    if (!billing && (amount == null || !Number.isFinite(numeric(amount)) || numeric(amount) < 0))
      block('A verified source invoice value is required before adding billing to the delivery.');
  }
  if (source.overrides?.quantitySplits?.length) block('This entry has production splits. Use the verified multi-item allocation workflow.');
  let patch = null, mode = 'ALREADY_RECORDED';
  if (!identity.delivery && !existingBilling && !owner) {
    mode = 'INVOICE_ONLY';
    patch = { dispatchType: 'Invoice', invoiceNo: identity.invoiceNo, isBillable: true,
      jobValue: String(amount).replaceAll(',', ''), ...(rate != null ? { rate: String(rate).replaceAll(',', '') } : {}) };
  } else if (identity.delivery && !physical.dnNo) {
    mode = 'LINK_DELIVERY'; patch = { dnNo: identity.dnNo, linkedDnNos: identity.dnNo };
  } else if (!identity.delivery && existingBilling && !owner && existingBilling.dispatchType === 'Only for Invoice') {
    mode = 'INVOICE_ONLY'; patch = { invoiceNo: identity.invoiceNo };
  }
  const expected = { ...deliverySnapshot(physical), ...patch };
  return { mode, outcome: issues.length ? 'REVIEW_REQUIRED' : patch ? 'READY_TO_POST' : 'ALREADY_RECORDED',
    issues, physical, physicals: [physical], existingBilling, patch, expected,
    patches: patch ? [{ id: physical.id, patch, expected }] : [],
    totalQuantity: numeric(physical.effectiveQty),
    evidence: [physical, ...(existingBilling && String(existingBilling.id) !== String(physical.id) ? [existingBilling] : [])].map(deliverySnapshot),
    additionalPhysicalQuantity: 0, nonJob };
}

function planMultipleDeliveries(source, transactions, nonJob) {
  const refs = deliveryReferences(source.linkedDnNos), scoped = scopedTransactions(source, transactions, nonJob);
  const issues = [], block = reason => issues.push({ code: 'delivery_identity_review', severity: 'block', reason });
  const groups = refs.map(ref => scoped.filter(tx => ['Delivery Note', 'Invoice'].includes(tx.dispatchType)
    && (deliveryText(tx.dnNo) === ref || deliveryReferences(tx.challanNo).includes(ref))));
  const physicals = [...new Map(groups.flat().map(tx => [String(tx.id), tx])).values()];
  if (!physicals.length) return null;
  if (refs.length > 20 || groups.some(group => group.length !== 1) || physicals.length !== refs.length)
    block('Every referenced D/N must identify exactly one distinct physical item entry. Missing, duplicate or overlapping deliveries need review.');
  const totalQuantity = physicals.reduce((sum, tx) => sum + numeric(tx.dispatchQty), 0);
  if (!equal(totalQuantity, source.quantity)) block('The sum of the referenced D/N item quantities must equal the invoice item quantity.');
  const amount = source.invoiceBilling?.jobValue ?? source.amount;
  const legacy = scoped.filter(tx => tx.dispatchType === 'Only for Invoice' && deliveryText(tx.invoiceNo) === deliveryText(source.voucherNumber));
  if (legacy.length > 1) block('This invoice has ambiguous existing billing. Reconcile it instead of billing the deliveries again.');
  const billing = legacy.length === 1 ? legacy[0] : null;
  const alreadyBilled = !billing && physicals.every(tx => tx.dispatchType === 'Invoice'
    && deliveryText(tx.invoiceNo) === deliveryText(source.voucherNumber));
  if (alreadyBilled && !equal(physicals.reduce((sum, tx) => sum + numeric(tx.jobValue), 0), amount))
    block('The existing invoice total differs from the source invoice value. Review its billing without adding another invoice.');
  if (billing) {
    const links = deliveryReferences([billing.dnNo, billing.linkedDnNos].filter(Boolean).join(', '));
    const owners = physicals.map(tx => deliveryText(tx.invoiceNo));
    if (!validId(billing.id) || !equal(billing.effectiveQty, 0) || !equal(billing.dispatchQty, source.quantity) || !equal(billing.jobValue, amount)
      || physicals.some(tx => ![tx.dnNo, tx.challanNo].some(key => key && links.includes(deliveryText(key))))
      || links.some(ref => !physicals.some(tx => [tx.dnNo, tx.challanNo].some(key => key && deliveryText(key) === ref)))
      || owners.some(owner => owner && owner !== deliveryText(source.voucherNumber)))
      block('The existing invoice billing does not uniquely cover these D/Ns, quantities and value. Do not add another bill.');
  }
  const allocationPayloads = physicals.map(tx => ({ dispatchQty: String(tx.dispatchQty) }));
  let values = new Map();
  try {
    values = allocatePairedInvoiceValues([{ ...source, amount, invoiceBilling: undefined, proposedPayloads: allocationPayloads }]);
  } catch (error) { block(error.message); }
  const plans = [];
  physicals.forEach((tx, index) => {
    const ref = refs.find(value => deliveryText(tx.dnNo) === value || deliveryReferences(tx.challanNo).includes(value));
    const otherIds = new Set(physicals.filter(other => String(other.id) !== String(tx.id)).map(other => String(other.id)));
    const ledger = transactions.filter(row => !otherIds.has(String(row.id)) && (!billing || String(row.id) !== String(billing.id)))
      .map(row => billing && String(row.id) === String(tx.id) ? { ...row, invoiceNo: '' } : row);
    const share = alreadyBilled ? tx.jobValue : values.get(allocationPayloads[index]);
    const perSource = { ...source, linkedDnNos: ref || '', quantity: numeric(tx.dispatchQty), amount: share,
      invoiceBilling: share == null ? undefined : { jobValue: share } };
    const per = planDeliveryReconciliation(perSource, ledger, { nonJob });
    if (!per) { block('A referenced delivery could not be verified for this invoice item and job card.'); return; }
    // A legacy aggregate billing row already holds the full invoice value.
    // Only ownership is missing on its physical DNs; never allocate value twice.
    if (billing) {
      issues.push(...per.issues);
      if (!tx.invoiceNo) plans.push({ id: tx.id, patch: { invoiceNo: source.voucherNumber }, expected: { ...deliverySnapshot(tx), invoiceNo: source.voucherNumber } });
    } else {
      issues.push(...per.issues);
      if (per.patch) plans.push({ id: tx.id, patch: per.patch, expected: per.expected });
    }
  });
  if (!billing && physicals.some(tx => tx.invoiceNo) && physicals.some(tx => !tx.invoiceNo))
    block('This invoice is only partly linked. Verify its existing request before any further billing update.');
  const evidence = [...physicals, ...(billing ? [billing] : [])].map(deliverySnapshot);
  return { mode: plans.length ? 'INVOICE_ONLY' : 'ALREADY_RECORDED',
    outcome: issues.length ? 'REVIEW_REQUIRED' : plans.length ? 'READY_TO_POST' : 'ALREADY_RECORDED',
    issues, physical: physicals[0], physicals, existingBilling: billing,
    patch: plans[0]?.patch || null, expected: plans.find(plan => String(plan.id) === String(physicals[0].id))?.expected || deliverySnapshot(physicals[0]),
    patches: plans, evidence, totalQuantity, additionalPhysicalQuantity: 0, nonJob };
}
