import { decimalProduct } from './dispatch-amendment.mjs';
import { effectiveDispatchSource } from './dispatch-effective-source.mjs';
import { isDispatchServiceCharge, invoiceBillingLineRoles } from './dispatch-charge-kind.mjs';

const terminal = new Set(['POSTED', 'ALREADY_RECORDED', 'POSTING', 'VERIFICATION_REQUIRED', 'FORCE_CLOSED', 'REJECTED', 'SOURCE_CANCELLED', 'SOURCE_OPTIONAL', 'SOURCE_REMOVED', 'SOURCE_CHANGED_AFTER_POST']);
const text = value => String(value ?? '').trim();
const normal = value => text(value).toLowerCase().replace(/\s+/g, ' ');
export const isInvoiceCharge = isDispatchServiceCharge;
const hold = message => Object.assign(new Error(message), { status: 409, code: 'DISPATCH_REVIEW_HOLD' });
function cents(value) {
  const match = /^(\d+)(?:\.(\d{1,2})0*)?$/.exec(text(value).replaceAll(',', ''));
  if (!match) throw hold('Invoice billing requires a printed, nonnegative amount with currency precision for every item and charge.');
  return BigInt(match[1]) * 100n + BigInt((match[2] || '').padEnd(2, '0'));
}
const currency = amount => `${amount / 100n}.${String(amount % 100n).padStart(2, '0')}`;

export function invoiceBillingSourceKey(row) {
  const source = effectiveDispatchSource(row);
  return JSON.stringify(['companyKey', 'voucherGuid', 'voucherNumber', 'voucherDate', 'partyName', 'sourceFingerprint',
    'itemName', 'description', 'quantity', 'rate', 'amount', 'jobReference', 'serialReference', 'lotReference', 'linkedDnNos']
    .map(key => String(source[key] ?? '')));
}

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

// Reusing a delivery must retain the same source-value checks as the normal
// invoice allocation workflow; otherwise packing could be lost or counted twice.
export function validateSingleItemInvoiceCharges(source, rows) {
  if (/delivery|^dn$|return/i.test(source.voucherTypeName || '')) return [];
  const charges = rows.filter(isInvoiceCharge);
  if (charges.some(row => Number(row.amount) !== 0)) {
    if (source.invoiceBilling?.jobValue == null) throw hold('Invoice charges need verified billing allocation before linking or posting.');
    allocatePairedInvoiceValues([{ ...source, proposedPayloads: [{ dispatchQty: String(source.quantity) }] }], { charges });
  }
  return charges.map(row => JSON.stringify([String(row._id), invoiceBillingSourceKey(row)])).sort();
}

// Deterministic source mapping only. Fresh ERP/DN verification still controls
// every write; this plan never supplies a JOB, DN or physical allocation.
export function planInvoiceBilling(rows) {
  if (!rows.length || rows.some(row => terminal.has(row.processingState) || row.attemptId || row.erpTransactionId)) return null;
  return planSourceInvoiceBilling(rows);
}

// Pure printed-source calculation, also used to verify an existing ERP bill.
// This supplies values only; it does not authorize any posting or update.
export function planSourceInvoiceBilling(rows, { includeDirectItems = false } = {}) {
  if (!rows.length) return null;
  const originals = new Map();
  rows = rows.map(row => {
    let source = effectiveDispatchSource(row);
    if (source.invoiceQuantityRole) {
      const choice = source.invoiceQuantityRole;
      if (!['physical_item', 'charge_only'].includes(choice.role) || choice.sourceKey !== invoiceBillingSourceKey(source))
        throw hold('Invoice source changed. Review which operation lines count goods quantity before posting.');
      source = { ...source, quantityRole: choice.role };
    }
    originals.set(source, row); return source;
  });
  const classified = invoiceBillingLineRoles(rows);
  classified.forEach((source, index) => { if (source !== rows[index]) originals.set(source, originals.get(rows[index])); });
  rows = classified;
  const first = rows[0];
  if (/delivery|^dn$|return/i.test(first.voucherTypeName || '') || rows.some(row => row.quantityRole === 'accounting_only' && !isInvoiceCharge(row))) return null;
  if (rows.some(row => row.companyKey !== first.companyKey || row.voucherGuid !== first.voucherGuid
    || row.voucherNumber !== first.voucherNumber || row.voucherDate !== first.voucherDate || normal(row.partyName) !== normal(first.partyName))) throw hold('Invoice billing source identity differs between item rows.');
  const charges = rows.filter(isInvoiceCharge);
  const items = rows.filter(row => !charges.includes(row));
  if (!items.length || (!includeDirectItems && !charges.length && !items.some(row => text(row.linkedDnNos)))) return null;
  const linked = items.some(row => text(row.linkedDnNos));
  if (items.some(row => (linked && !text(row.linkedDnNos)) || !(Number(row.quantity) > 0))) throw hold('Every physical invoice item needs its own linked DN and positive invoiced quantity.');
  const allocated = new Map(items.map(row => [row, []]));
  for (const charge of charges) {
    // Equal quantities and row order do not identify an item. A charge must
    // have one source-compatible target; existing explicit links stay binding.
    const candidates = items.filter(row => {
      if (!charge.billingAllocations && charge.billingIncludedInLineId != null && String(charge.billingIncludedInLineId) !== String(row._id)) return false;
      return ['jobReference', 'serialReference', 'lotReference'].every(key =>
        !text(charge[key]) || (text(row[key]) && normal(charge[key]) === normal(row[key])));
    });
    if (!candidates.length) throw hold('Invoice charges reference a different JOB/item; their billing allocation needs review.');
    if (charge.billingAllocations) {
      const shares = charge.billingAllocations, evidence = charge.billingAllocationEvidence;
      if (!Array.isArray(shares) || !shares.length || shares.length > items.length
        || new Set(shares.map(share => String(share.lineId))).size !== shares.length)
        throw hold('Each service charge needs unique invoice item allocations.');
      if (evidence?.sourceKey !== invoiceBillingSourceKey(charge)) throw hold('Service charge source changed. Review its billing allocation again.');
      let total = 0n;
      for (const share of shares) {
        const target = candidates.find(row => String(row._id) === String(share.lineId));
        if (!target) throw hold('Service charge allocation references a different JOB/item or invoice.');
        if (evidence.targetKeys?.[String(target._id)] !== invoiceBillingSourceKey(target))
          throw hold('A target item changed. Review its service charge allocation again.');
        const amount = cents(share.amount); total += amount;
        allocated.get(target).push({ charge, amount });
      }
      if (total !== cents(charge.amount)) throw hold('Allocated service charge amounts must equal the full printed charge value.');
      continue;
    }
    if (candidates.length !== 1) throw hold('Packing/charge value belongs to multiple invoice products. Supply an explicit billing allocation before posting.');
    allocated.get(candidates[0]).push({ charge, amount: cents(charge.amount) });
  }
  return { items: items.map(row => {
    const itemCharges = allocated.get(row);
    const chargeValue = itemCharges.reduce((sum, share) => sum + share.amount, 0n);
    const printingValue = cents(row.amount), value = printingValue + chargeValue;
    if (row.invoiceBilling?.jobValue != null && cents(row.invoiceBilling.jobValue) !== value) throw hold('Approved billing value differs from the printed item and charge amounts.');
    return { row: originals.get(row), billing: { calculationVersion: 3, mode: linked ? 'verified-linked-delivery-value-only' : 'direct-invoice-item-value', jobValue: currency(value),
      printingValue: currency(printingValue), packingValue: currency(chargeValue), gstExcluded: true,
      physicalQuantity: Number(row.quantity),
      chargeBreakdown: itemCharges.map(({ charge, amount }) => ({ id: String(charge._id), itemName: charge.itemName,
        sourceQuantity: charge.quantity, sourceAmount: currency(cents(charge.amount)), amount: currency(amount) })),
      includedChargeIds: itemCharges.map(({ charge }) => String(charge._id)), additionalPhysicalQuantity: linked ? 0 : Number(row.quantity) } };
  }), charges: charges.map(row => originals.get(row)) };
}
