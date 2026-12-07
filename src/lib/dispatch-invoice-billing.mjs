import { decimalProduct } from './dispatch-amendment.mjs';

const terminal = new Set(['POSTED', 'ALREADY_RECORDED', 'POSTING', 'VERIFICATION_REQUIRED', 'REJECTED', 'SOURCE_CANCELLED', 'SOURCE_OPTIONAL', 'SOURCE_REMOVED', 'SOURCE_CHANGED_AFTER_POST']);
const text = value => String(value ?? '').trim();
const normal = value => text(value).toLowerCase().replace(/\s+/g, ' ');
const chargeName = /^(?:shrink\s*wrap|cartons?|bundles?|graning(?: charges)?|graining(?: charges)?|exposing(?:\s*\(.*\))?|spot\s*u\.?\s*v(?: charges)?|frame cha(?:r)?ges|freight charges|packing charges)$/i;
export const isInvoiceCharge = row => row.quantityRole === 'charge_only' || chargeName.test(text(row.itemName));
const hold = message => Object.assign(new Error(message), { status: 409, code: 'DISPATCH_REVIEW_HOLD' });
function cents(value) {
  const match = /^(\d+)(?:\.(\d{1,2})0*)?$/.exec(text(value).replaceAll(',', ''));
  if (!match) throw hold('Invoice billing requires a printed, nonnegative amount with currency precision for every item and charge.');
  return BigInt(match[1]) * 100n + BigInt((match[2] || '').padEnd(2, '0'));
}
const currency = amount => `${amount / 100n}.${String(amount % 100n).padStart(2, '0')}`;

// A source item can be split across several verified physical deliveries. Its
// printed value (including allocated packing) belongs to the whole item once.
export function allocatePairedInvoiceValues(rows, { charges = [] } = {}) {
  const values = new Map();
  const printedValuesAvailable = rows.every(row => row.amount != null);
  if (charges.length && !printedValuesAvailable) throw hold('Original item values are required to verify invoice charges.');
  let printedTotal = charges.reduce((sum, row) => sum + cents(row.amount), 0n), allocatedTotal = 0n;
  const quantity = value => {
    const match = /^(\d+)(?:\.(\d+))?$/.exec(text(value));
    if (!match || !Number.isFinite(Number(value)) || !(Number(value) > 0)) throw hold('Invoice allocation needs positive decimal quantities.');
    return { coefficient: BigInt(match[1] + (match[2] || '')), scale: (match[2] || '').length };
  };
  for (const row of rows) {
    const payloads = row.proposedPayloads || [];
    if (!payloads.length) throw hold('Invoice allocation payloads are missing.');
    const quantities = [quantity(row.quantity), ...payloads.map(payload => quantity(payload.dispatchQty))];
    const scale = Math.max(...quantities.map(part => part.scale));
    const units = quantities.map(part => part.coefficient * 10n ** BigInt(scale - part.scale));
    const totalQuantity = units.shift();
    if (units.reduce((sum, value) => sum + value, 0n) !== totalQuantity)
      throw hold('Invoice split quantities must equal the original item quantity before any delivery is posted.');
    const totalValue = row.invoiceBilling?.jobValue ?? row.amount;
    const amount = totalValue != null ? cents(totalValue) : payloads.reduce((sum, payload) =>
      sum + cents(payload.jobValue ?? decimalProduct(payload.rate, payload.dispatchQty)), 0n);
    allocatedTotal += amount;
    if (row.amount != null) {
      const printing = cents(row.amount); printedTotal += printing;
      if (amount < printing || (!charges.length && amount !== printing))
        throw hold('Allocated invoice value differs from its printed item value; recheck the billing allocation.');
    }
    const shares = units.map((qty, index) => ({ index, value: amount * qty / totalQuantity, remainder: amount * qty % totalQuantity }));
    let remainder = amount - shares.reduce((sum, share) => sum + share.value, 0n);
    for (const share of [...shares].sort((a, b) => a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1)) {
      if (!remainder) break;
      share.value++; remainder--;
    }
    shares.forEach(share => values.set(payloads[share.index], currency(share.value)));
  }
  if (printedValuesAvailable && allocatedTotal !== printedTotal)
    throw hold('Allocated invoice values do not match the printed items and charges. Recheck billing before posting.');
  return values;
}

// Deterministic source mapping only. Fresh ERP/DN verification still controls
// every write; this plan never supplies a JOB, DN or physical allocation.
export function planInvoiceBilling(rows) {
  if (!rows.length || rows.some(row => terminal.has(row.processingState) || row.attemptId || row.erpTransactionId)) return null;
  const first = rows[0];
  if (/delivery|^dn$|return/i.test(first.voucherTypeName || '') || rows.some(row => row.quantityRole === 'accounting_only')) return null;
  if (rows.some(row => row.companyKey !== first.companyKey || row.voucherGuid !== first.voucherGuid
    || row.voucherNumber !== first.voucherNumber || row.voucherDate !== first.voucherDate || normal(row.partyName) !== normal(first.partyName))) throw hold('Invoice billing source identity differs between item rows.');
  const charges = rows.filter(isInvoiceCharge);
  const items = rows.filter(row => !charges.includes(row));
  if (!items.length || (!charges.length && !items.some(row => text(row.linkedDnNos)))) return null;
  const linked = items.some(row => text(row.linkedDnNos));
  if (items.some(row => (linked && !text(row.linkedDnNos)) || !(Number(row.quantity) > 0))) throw hold('Every physical invoice item needs its own linked DN and positive invoiced quantity.');
  const allocated = new Map(items.map(row => [row, []]));
  for (const charge of charges) {
    // Equal quantities and row order do not identify an item. A charge must
    // have one source-compatible target; existing explicit links stay binding.
    const candidates = items.filter(row => {
      if (charge.billingIncludedInLineId != null && String(charge.billingIncludedInLineId) !== String(row._id)) return false;
      return ['jobReference', 'serialReference', 'lotReference'].every(key =>
        !text(charge[key]) || (text(row[key]) && normal(charge[key]) === normal(row[key])));
    });
    if (!candidates.length) throw hold('Invoice charges reference a different JOB/item; their billing allocation needs review.');
    if (candidates.length !== 1) throw hold('Packing/charge value belongs to multiple invoice products. Supply an explicit billing allocation before posting.');
    allocated.get(candidates[0]).push(charge);
  }
  return { items: items.map(row => {
    const itemCharges = allocated.get(row);
    const chargeValue = itemCharges.reduce((sum, charge) => sum + cents(charge.amount), 0n);
    const printingValue = cents(row.amount), value = printingValue + chargeValue;
    if (row.invoiceBilling?.jobValue != null && cents(row.invoiceBilling.jobValue) !== value) throw hold('Approved billing value differs from the printed item and charge amounts.');
    return { row, billing: { calculationVersion: 2, mode: linked ? 'verified-linked-delivery-value-only' : 'direct-invoice-item-value', jobValue: currency(value),
      printingValue: currency(printingValue), packingValue: currency(chargeValue), gstExcluded: true,
      includedChargeIds: itemCharges.map(charge => String(charge._id)), additionalPhysicalQuantity: linked ? 0 : Number(row.quantity) } };
  }), charges };
}
