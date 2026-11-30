// Printed delivery prices are source evidence, never invoice billing authority.
export const dispatchValueFields = ['rate', 'amount', 'jobValue', 'taxableValue', 'taxableAmount', 'taxAmount',
  'tax', 'taxRate', 'gstRate', 'gstAmount', 'cgst', 'sgst', 'igst', 'cess', 'cgstRate', 'sgstRate', 'igstRate',
  'cgstAmount', 'sgstAmount', 'igstAmount', 'cessAmount'];

export function uninvoicedDelivery(payload) {
  return payload.dispatchType === 'Delivery Note' && !String(payload.invoiceNo || '').trim();
}

export function applyDispatchValuePolicy(payload) {
  if (!uninvoicedDelivery(payload)) return { ...payload };
  const result = { ...payload };
  for (const field of dispatchValueFields) delete result[field];
  return result;
}

export function equalDispatchSnapshotNumber(field, left, right) {
  const blank = value => value == null || String(value).trim() === '';
  if (dispatchValueFields.includes(field) && blank(left) && blank(right)) return true;
  return !blank(left) && !blank(right) && Number.isFinite(Number(left)) && Number(left) === Number(right);
}
