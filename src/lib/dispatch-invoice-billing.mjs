const terminal = new Set(['POSTED', 'ALREADY_RECORDED', 'POSTING', 'VERIFICATION_REQUIRED', 'REJECTED', 'SOURCE_CANCELLED', 'SOURCE_OPTIONAL', 'SOURCE_REMOVED', 'SOURCE_CHANGED_AFTER_POST']);
const text = value => String(value ?? '').trim();
const normal = value => text(value).toLowerCase().replace(/\s+/g, ' ');
const chargeName = /^(?:shrink\s*wrap|cartons?|bundles?|graning(?: charges)?|graining(?: charges)?|exposing(?:\s*\(.*\))?|spot\s*u\.?\s*v(?: charges)?|frame cha(?:r)?ges|freight charges|packing charges)$/i;
const hold = message => Object.assign(new Error(message), { status: 409, code: 'DISPATCH_REVIEW_HOLD' });
function cents(value) {
  const match = /^(\d+)(?:\.(\d{1,2})0*)?$/.exec(text(value).replaceAll(',', ''));
  if (!match) throw hold('Invoice billing requires a printed, nonnegative amount with currency precision for every item and charge.');
  return BigInt(match[1]) * 100n + BigInt((match[2] || '').padEnd(2, '0'));
}
const currency = amount => `${amount / 100n}.${String(amount % 100n).padStart(2, '0')}`;

// Deterministic source mapping only. Fresh ERP/DN verification still controls
// every write; this plan never supplies a JOB, DN or physical allocation.
export function planInvoiceBilling(rows) {
  if (!rows.length || rows.some(row => terminal.has(row.processingState) || row.attemptId || row.erpTransactionId)) return null;
  const first = rows[0];
  if (/delivery|^dn$|return/i.test(first.voucherTypeName || '') || rows.some(row => row.quantityRole === 'accounting_only')) return null;
  if (rows.some(row => row.companyKey !== first.companyKey || row.voucherGuid !== first.voucherGuid
    || row.voucherNumber !== first.voucherNumber || row.voucherDate !== first.voucherDate || normal(row.partyName) !== normal(first.partyName))) throw hold('Invoice billing source identity differs between item rows.');
  const charges = rows.filter(row => row.quantityRole === 'charge_only' || chargeName.test(text(row.itemName)));
  const items = rows.filter(row => !charges.includes(row));
  if (!items.length || !items.some(row => text(row.linkedDnNos))) return null;
  if (items.some(row => !text(row.linkedDnNos) || !(Number(row.quantity) > 0))) throw hold('Every physical invoice item needs its own linked DN and positive invoiced quantity.');
  if (charges.length && items.length !== 1) throw hold('Packing/charge value belongs to multiple invoice products. Supply an explicit billing allocation before posting.');
  if (charges.some(row => text(row.jobReference) && text(items[0].jobReference) && text(row.jobReference) !== text(items[0].jobReference))) throw hold('Invoice charges reference a different JOB; their billing allocation needs review.');
  const chargeValue = charges.reduce((sum, row) => sum + cents(row.amount), 0n);
  return { items: items.map(row => {
    const printingValue = cents(row.amount), value = printingValue + chargeValue;
    if (row.invoiceBilling?.jobValue != null && cents(row.invoiceBilling.jobValue) !== value) throw hold('Approved billing value differs from the printed item and charge amounts.');
    return { row, billing: { calculationVersion: 1, mode: 'verified-linked-delivery-value-only', jobValue: currency(value),
      printingValue: currency(printingValue), packingValue: currency(chargeValue), gstExcluded: true,
      includedChargeIds: charges.map(charge => String(charge._id)), additionalPhysicalQuantity: 0 } };
  }), charges };
}
