// Keep immutable evidence separate, but use the same corrected business values
// for matching, API read-back and posting.
import { effectiveDispatchSource as effective } from '../../bridge/dispatch-references.mjs';
export const effectiveDispatchSource = effective;

export function isPhysicalDelivery(row) {
  return /delivery|^dn$/i.test(row.voucherTypeName || '') && Number(row.quantity) > 0
    && !['charge_only', 'accounting_only'].includes(row.quantityRole);
}

export function isLegacySheetDelivery(row) {
  return isPhysicalDelivery(row) && (row.sourceKind === 'tally-sheet' || row.bridgeId === 'google-sheet-import');
}

export function dispatchSourceState(document) {
  if (document.isCancelled) return 'SOURCE_CANCELLED';
  // Tally treats Delivery Challans as optional accounting vouchers. A physical
  // DN is still a dispatch document, unlike an optional sales invoice.
  const physicalDn = /delivery|^dn$/i.test(document.voucherTypeName || '')
    && document.lines?.some(line => Number(line.quantity) > 0);
  return document.isOptional && !physicalDn ? 'SOURCE_OPTIONAL' : 'UNPROCESSED';
}
