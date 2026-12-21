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
  if (field === 'rate') {
    // Older confirmed writes preserve Tally's unit suffix in both snapshots.
    // Compare only two explicit, identical rate bases; never strip a unit from
    // one side or equate per-piece and per-hundred rates.
    const rate = value => String(value ?? '').trim().match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*\/\s*([a-z0-9][a-z0-9 ._-]*)$/i);
    const a = rate(left), b = rate(right);
    if (a && b) return Number.isFinite(Number(a[1])) && Number(a[1]) === Number(b[1])
      && a[2].trim().toLowerCase() === b[2].trim().toLowerCase();
  }
  return !blank(left) && !blank(right) && Number.isFinite(Number(left)) && Number(left) === Number(right);
}
