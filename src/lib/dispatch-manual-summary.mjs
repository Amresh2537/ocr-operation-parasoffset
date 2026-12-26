import { createHash } from 'node:crypto';
import { dispatchDocumentIdentity } from './dispatch-document-identity.mjs';
import { matchingPostingRule, postingCapacity } from './dispatch-posting-rules.mjs';
import { planDeliveryReconciliation } from './dispatch-delivery-reconciliation.mjs';

const text = value => String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toUpperCase();
const number = value => value == null || String(value).trim() === '' ? NaN : Number(String(value).replaceAll(',', ''));
const refs = value => [...new Set(String(value || '').split(/[,;\s]+/).filter(Boolean))];
const sameItem = (tx, target) => Number(tx.jobCardNo) === Number(target.jobNo)
  && (target.jobCardId == null ? tx.jobCardId == null : Number(tx.jobCardId) === Number(target.jobCardId))
  && text(tx.itemName) === text(target.itemName);
const fail = reason => ({ code: 'manual_quantity_validation', reason });

// Pure plan: document quantity is separate from additional physical quantity.
// Only fresh ERP transaction identities establish a previously counted delivery.
export function planManualDispatch({ source, target, payloads, transactions, balance, rules = [] }) {
  const identity = dispatchDocumentIdentity(source), quantity = number(source.quantity);
  const issues = [], history = transactions.filter(tx => sameItem(tx, target));
  const deliveryMatch = planDeliveryReconciliation({ ...source, itemName: target.itemName, partyName: target.partyName,
    jobReference: String(target.jobNo) }, history);
  if (deliveryMatch) issues.push(...deliveryMatch.issues);
  const ids = history.map(tx => String(tx.id));
  if (history.some(tx => tx.id == null) || new Set(ids).size !== ids.length) issues.push(fail('ERP history has missing or repeated transaction IDs. Verify it before saving.'));
  if (!(quantity > 0) || payloads.some(payload => !(number(payload.dispatchQty) > 0))
    || Math.abs(payloads.reduce((sum, payload) => sum + number(payload.dispatchQty), 0) - quantity) > 0.000001)
    issues.push(fail('Item allocations must be positive and total exactly the document quantity.'));
  if (!identity.documentNumber || !identity.transactionKey || !source.voucherDate) issues.push(fail('Document number, challan identity and date are required.'));
  const physical = history.filter(tx => ['Delivery Note', 'Invoice'].includes(tx.dispatchType) && number(tx.effectiveQty) > 0);
  if (history.some(tx => !Number.isFinite(number(tx.effectiveQty)) || (number(tx.effectiveQty) < 0 && tx.dispatchType !== 'Material Return')
    || (['Delivery Note', 'Invoice'].includes(tx.dispatchType) && number(tx.effectiveQty) !== number(tx.dispatchQty))
    || (tx.dispatchType === 'Only for Invoice' && number(tx.effectiveQty) !== 0)))
    issues.push(fail('Existing ERP physical quantities are incomplete or inconsistent. Reconcile them before saving.'));
  const sameChallan = tx => refs(tx.challanNo).some(ref => refs(identity.transactionKey).some(key => text(key) === text(ref)));
  for (const tx of physical) if (physical.some(other => String(other.id) !== String(tx.id)
    && sameChallan(tx) && sameChallan(other) && tx.dispatchType !== other.dispatchType)) {
    issues.push(fail('ERP already counts both an invoice and a delivery for this challan. Correct the existing duplicate before another entry.')); break;
  }
  const exact = history.filter(tx => identity.delivery
    ? number(tx.effectiveQty) > 0 && text(tx.dnNo) === text(identity.dnNo)
    : tx.dispatchType !== 'Delivery Note' && text(tx.invoiceNo) === text(identity.invoiceNo));
  let mode = identity.delivery ? 'NEW_DELIVERY' : 'NEW_INVOICE', additional = quantity, existing = null, linked = [];
  if (exact.length) {
    if (exact.length !== 1 || number(exact[0].dispatchQty) !== quantity) issues.push(fail('This document already exists with a different or ambiguous quantity. Reconcile the existing entry; do not submit again.'));
    else {
      mode = 'ALREADY_RECORDED'; additional = 0; existing = exact[0];
      const printedLinks = refs(source.linkedDnNos);
      const savedLinks = refs([existing.dnNo, existing.linkedDnNos, existing.challanNo].filter(Boolean).join(', '));
      if (!identity.delivery && printedLinks.some(ref => !savedLinks.some(saved => text(saved) === text(ref))))
        issues.push(fail('This invoice is already recorded, but its saved D/N links differ from the source. Reconcile the existing references without creating another delivery.'));
    }
  } else if (identity.delivery) {
    const invoices = physical.filter(tx => sameChallan(tx) && tx.dispatchType === 'Invoice');
    if (invoices.length) {
      if (invoices.length !== 1 || number(invoices[0].dispatchQty) !== quantity || (invoices[0].dnNo && text(invoices[0].dnNo) !== text(identity.dnNo)))
        issues.push(fail('This challan is already counted on an invoice with a different quantity or D/N. Review the existing allocation.'));
      else { mode = 'LINK_DELIVERY'; additional = 0; existing = invoices[0]; }
    } else if (physical.some(sameChallan)) issues.push(fail('A physical delivery already uses this challan. Verify its document before saving.'));
  } else {
    const references = refs(source.linkedDnNos);
    linked = physical.filter(tx => tx.dnNo && (references.length ? references.some(ref => text(ref) === text(tx.dnNo) || text(ref) === text(tx.challanNo)) : sameChallan(tx)));
    if (references.length || linked.length) {
      mode = 'INVOICE_ONLY'; additional = 0;
      if (!linked.length || references.some(ref => !linked.some(tx => text(ref) === text(tx.dnNo) || text(ref) === text(tx.challanNo)))
        || linked.some(tx => tx.invoiceNo && text(tx.invoiceNo) !== text(identity.invoiceNo))
        || Math.abs(linked.reduce((sum, tx) => sum + number(tx.dispatchQty), 0) - quantity) > 0.000001
        || new Set(linked.map(tx => text(tx.dnNo))).size !== linked.length
        || linked.some(tx => String(tx.dispatchDate).slice(0, 10) > String(source.voucherDate).slice(0, 10)))
        issues.push(fail('Invoice quantity must equal its uniquely identified delivered quantity, and the D/N must not belong to another invoice.'));
      if (payloads.length !== 1) issues.push(fail('Multiple item/order splits require the verified invoice allocation workflow before manual billing.'));
    } else if (physical.some(sameChallan)) issues.push(fail('This challan already has a physical entry. Resolve its missing D/N link before saving.'));
  }
  const ledgerQty = history.reduce((sum, tx) => sum + number(tx.effectiveQty), 0);
  const dispatched = number(balance.dispatchedQty), ordered = number(target.qty);
  const balanceVerified = Number.isFinite(dispatched) && Number.isFinite(ledgerQty) && Math.abs(dispatched - ledgerQty) <= 0.000001;
  if (!balanceVerified)
    issues.push(fail('ERP item balance does not agree with its transaction history. Verify the previous entry before saving.'));
  if (!(ordered > 0)) issues.push(fail('ERP order quantity cannot be verified.'));
  const rule = matchingPostingRule(rules, { ...source, partyName: target.partyName }, { partyName: target.partyName, itemName: target.itemName, jobCardNo: target.jobNo });
  const tolerance = rule?.tolerancePercent || 0, allowed = ordered * (1 + tolerance / 100), projected = dispatched + additional;
  if (additional > 0 && projected > allowed + 0.000001) issues.push(fail(`Cannot add ${additional}: ${dispatched} already dispatched; allowed total ${allowed} (${tolerance}% saved tolerance). Manual approval cannot override this limit.`));
  const orderQuantities = new Map();
  for (const payload of payloads) if (payload.dispatchOrderId)
    orderQuantities.set(String(payload.dispatchOrderId), (orderQuantities.get(String(payload.dispatchOrderId)) || 0) + number(payload.dispatchQty));
  if (additional > 0) for (const [id, requested] of orderQuantities) {
    const order = target.orders.find(order => String(order.id) === id);
    if (!order) { issues.push(fail(`ERP order ${id} is not verified for this item.`)); continue; }
    try {
      postingCapacity({ ...source, partyName: target.partyName }, { ...order, partyName: target.partyName,
        jobCardNo: target.jobNo, itemName: target.itemName }, requested, rules, history);
    } catch (error) { issues.push(fail(error.message)); }
  }
  const planned = mode === 'INVOICE_ONLY' ? payloads.map(payload => ({ ...payload, dispatchType: 'Only for Invoice', effectiveQty: '0',
    dnNo: linked.length === 1 ? linked[0].dnNo : '', linkedDnNos: linked.map(tx => tx.dnNo).join(', '), linkedDnIds: linked.map(tx => Number(tx.id)) })) : payloads;
  const summary = { mode, canSubmit: issues.length === 0, documentNumber: identity.documentNumber, challanNo: identity.transactionKey,
    job: target.jobNo, serial: target.serialNumber, itemName: target.itemName, sourceBuyer: source.partyName, erpBuyer: target.partyName,
    documentQuantity: quantity, orderedQuantity: ordered, alreadyDispatched: balanceVerified ? dispatched : null, additionalPhysicalQuantity: additional,
    resultingDispatched: balanceVerified ? projected : null, remainingQuantity: balanceVerified ? Math.max(0, ordered - projected) : null,
    balanceVerified, balanceDispatchedQuantity: Number.isFinite(dispatched) ? dispatched : null,
    historyDispatchedQuantity: Number.isFinite(ledgerQty) ? ledgerQty : null,
    excessQuantity: Math.max(0, projected - ordered), tolerancePercent: tolerance, allowedQuantity: allowed,
    invoiceAmount: source.invoiceBilling?.jobValue ?? source.amount ?? null,
    linkedDocuments: [...linked, ...(existing ? [existing] : [])].map(tx => ({ id: tx.id, challanNo: tx.challanNo, dnNo: tx.dnNo, invoiceNo: tx.invoiceNo, quantity: number(tx.dispatchQty), physicalQuantity: number(tx.effectiveQty) })), issues };
  return { summary, payloads: planned, existing, linked };
}

export function manualSummaryToken(line, source, plan, transactions, balance, rules, actor) {
  return createHash('sha256').update(JSON.stringify({ id: String(line._id), version: line.version, actor: actor?.userId,
    source: Object.fromEntries(['voucherNumber', 'voucherDate', 'voucherTypeName', 'partyName', 'itemName', 'description', 'quantity', 'challanNo', 'linkedDnNos', 'jobReference', 'serialReference', 'rate', 'amount', 'invoiceBilling'].map(key => [key, source[key]])),
    summary: plan.summary, payloads: plan.payloads.map(({ remarks, createdBy, ...payload }) => { void remarks; void createdBy; return payload; }), balance,
    transactions: [...transactions].sort((a, b) => Number(a.id) - Number(b.id)),
    rules: rules.map(rule => [rule._id, rule.version, rule.active, rule.tolerancePercent]).sort(),
  })).digest('hex');
}
