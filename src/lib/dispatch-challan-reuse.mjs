import { normalizeDispatchText } from './dispatch-rules.mjs';

const text = value => String(value ?? '').trim();

// A reused challan alone does not prove a duplicate physical dispatch. Only
// separate, fully identified standalone invoices with a different allocation
// qualify for a warning. Shared DN links and uncertain identities stay guarded.
export function challanReuseEvidence(payload, transactions) {
  const otherInvoices = transactions.filter(row => {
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
      reason: `Warning: challan ${payload.challanNo} is also used on invoice ${invoices.join(', ')}. The other entries belong to different jobs. Check the challan against the source document.`,
    } : null,
  };
}

export function savedDispatchPayloads(row) {
  return row.writePayloads?.length ? row.writePayloads : row.proposedPayloads || [];
}
