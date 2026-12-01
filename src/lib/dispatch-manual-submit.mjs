import { dispatchDocumentIdentity } from './dispatch-document-identity.mjs';
import { applyDispatchValuePolicy } from './dispatch-value-policy.mjs';

// The reviewer selects the values; this path does not run matching or capacity
// rules. Missing ERP identifiers stay missing so ERP can accept or reject them.
export function manualDispatchPayloads(source, line, provenance) {
  const identity = dispatchDocumentIdentity(source);
  const values = line.overrides?.values || {};
  const splits = line.overrides?.quantitySplits || [];
  const selections = splits.length ? splits : [{ orderId: values.orderId, quantity: source.quantity }];
  return selections.map(selection => {
    const proposed = (line.proposedPayloads || []).filter(item =>
      (!selection.orderId || Number(item.dispatchOrderId) === Number(selection.orderId))
      && String(item.jobCardNo) === String(source.jobReference)
      && String(source.serialReference || '') === String(line.serialReference || ''));
    const candidate = proposed.length === 1 ? proposed[0] : {};
    const order = (line.candidateOrders || []).find(item => selection.orderId && Number(item.id) === Number(selection.orderId)) || {};
    const dispatchType = identity.delivery ? 'Delivery Note' : source.linkedDnNos ? 'Only for Invoice' : 'Invoice';
    const quantity = String(selection.quantity ?? '');
    return Object.fromEntries(Object.entries(applyDispatchValuePolicy({
      challanNo: identity.transactionKey, dispatchDate: source.voucherDate,
      dispatchQty: quantity, effectiveQty: dispatchType === 'Only for Invoice' ? '0' : quantity,
      itemName: order.itemName || candidate.itemName || String(source.description || '').split(/\r?\n/)[0] || source.itemName,
      partyName: order.partyName || candidate.partyName || source.partyName,
      jobCardNo: source.jobReference ? Number(source.jobReference) || source.jobReference : undefined,
      jobCardId: order.jobCardId ?? candidate.jobCardId,
      dispatchOrderId: selection.orderId ?? candidate.dispatchOrderId,
      serialNumber: source.serialReference || undefined,
      dispatchType, invoiceNo: identity.invoiceNo, dnNo: identity.dnNo,
      linkedDnNos: String(source.linkedDnNos || ''), poNo: source.poNumber || '', unit: source.unit || '',
      rate: source.rate == null ? undefined : String(source.rate),
      jobValue: source.invoiceBilling?.jobValue ?? source.amount,
      isAdhoc: true, isBillable: !identity.delivery,
      createdBy: provenance.createdBy,
      remarks: `Manual approval; matching and business rules bypassed. [OCR attempt=${provenance.attemptId}; actor=${provenance.actorId}; at=${new Date(provenance.at).toISOString()}]`,
    })).filter(([, value]) => value != null));
  });
}
