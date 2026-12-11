import { normalizeDispatchText, transactionMatchesPayload, clientMatches } from './dispatch-rules.mjs';

const text = value => String(value ?? '').trim();

// A reused challan alone does not prove a duplicate physical dispatch. Only
// separate, fully identified standalone invoices with a different allocation
// qualify for a warning. Shared DN links and uncertain identities stay guarded.
export function challanReuseEvidence(payload, transactions, knownSiblingPayloads = []) {
  // A multi-item DN can already have both delivery and invoice records for its
  // saved siblings. Account for an invoice only through a freshly verified DN
  // transaction belonging to one of those siblings, never through challan alone.
  const siblingInvoice = row => payload.dispatchType === 'Delivery Note' && text(payload.dnNo)
    && row.dispatchType === 'Invoice' && row.id != null && text(row.invoiceNo)
    && Number(payload.jobCardNo) > 0 && Number(row.jobCardNo) > 0 && Number(payload.jobCardNo) !== Number(row.jobCardNo)
    && normalizeDispatchText(row.challanNo) === normalizeDispatchText(payload.challanNo)
    && clientMatches(row.partyName, payload.partyName)
    && (!text(row.dnNo) || normalizeDispatchText(row.dnNo) === normalizeDispatchText(payload.dnNo))
    && (!text(row.linkedDnNos) || normalizeDispatchText(row.linkedDnNos) === normalizeDispatchText(payload.dnNo))
    && knownSiblingPayloads.some(sibling => sibling.dispatchType === 'Delivery Note'
      && normalizeDispatchText(sibling.dnNo) === normalizeDispatchText(payload.dnNo)
      && normalizeDispatchText(sibling.challanNo) === normalizeDispatchText(payload.challanNo)
      && transactions.some(delivery => delivery.id != null && delivery.dispatchType === 'Delivery Note'
        && transactionMatchesPayload(delivery, sibling, { strictDocument: true, requireItemMapping: true })
        && Number(delivery.jobCardNo) === Number(row.jobCardNo)
        && (delivery.jobCardId == null ? row.jobCardId == null : Number(delivery.jobCardId) === Number(row.jobCardId))
        && normalizeDispatchText(delivery.itemName) === normalizeDispatchText(row.itemName)
        && text(delivery.itemName) && clientMatches(delivery.partyName, row.partyName)
        && (!text(delivery.itemCode) || text(delivery.itemCode) === text(row.itemCode))
        && Number(delivery.dispatchQty) > 0 && Number(delivery.dispatchQty) === Number(row.dispatchQty)
        && text(delivery.dispatchDate).slice(0, 10) === text(row.dispatchDate).slice(0, 10)));
  const otherInvoices = transactions.filter(row => {
    if (siblingInvoice(row)) return true;
    if (payload.dispatchType !== 'Invoice' || row.dispatchType !== 'Invoice'
      || !text(payload.invoiceNo) || !text(row.invoiceNo)
      || normalizeDispatchText(payload.invoiceNo) === normalizeDispatchText(row.invoiceNo)
      || !text(payload.challanNo) || normalizeDispatchText(payload.challanNo) !== normalizeDispatchText(row.challanNo)
      || [payload.dnNo, payload.linkedDnNos, row.dnNo, row.linkedDnNos].some(text)) return false;
    if (Number(payload.jobCardId) > 0 && Number(payload.jobCardId) === Number(row.jobCardId)) return false;
    const jobsKnown = /^\d+$/.test(text(payload.jobCardNo)) && Number(payload.jobCardNo) > 0
      && /^\d+$/.test(text(row.jobCardNo)) && Number(row.jobCardNo) > 0;
    return jobsKnown && text(payload.itemName) && text(row.itemName)
      && Number(row.jobCardNo) !== Number(payload.jobCardNo);
  });
  const invoices = [...new Set(otherInvoices.map(row => text(row.invoiceNo)))];
  return {
    remaining: transactions.filter(row => !otherInvoices.includes(row)),
    otherInvoices,
    warning: invoices.length ? {
      code: 'challan_reused_other_invoice', severity: 'visibility',
      reason: payload.dispatchType === 'Delivery Note'
        ? `Challan ${payload.challanNo}: invoice ${invoices.join(', ')} belongs to already recorded sibling items on DN ${payload.dnNo}. This selected item still requires its own verified ERP save.`
        : `Warning: challan ${payload.challanNo} is also used on invoice ${invoices.join(', ')}. The other entries belong to different jobs. Check the challan against the source document.`,
    } : null,
  };
}

export function savedDispatchPayloads(row) {
  return row.writePayloads?.length ? row.writePayloads : row.proposedPayloads || [];
}
