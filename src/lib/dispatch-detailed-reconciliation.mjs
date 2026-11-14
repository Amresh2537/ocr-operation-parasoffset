import { normalizeDispatchText } from './dispatch-rules.mjs';

// The detailed sales register calls a linked DN a "challan". It is not the
// numeric challan key in ERP. This path only recognizes an existing write;
// it never supplies an inferred identity to a new ERP POST.
export function detailedDocumentLookup(source) {
  const context = source.invoiceContext;
  if (!source.detailedJsonMapping?.sha256 || source.quantityRole !== 'physical_item'
    || context?.quantityVerification !== 'source_dn_quantity_match'
    || context.challanNumbers?.length !== 1 || !context.invoiceNumber) return null;
  const dnNo = context.challanNumbers[0];
  if (source.challanNo !== dnNo || source.reviewHold
    || source.detailedJsonMapping.evidence?.allocationRequired
    || context.jobNumbersNeedingConfirmation?.length) return null;
  const delivery = /delivery|^dn$/i.test(source.voucherTypeName || '');
  if (source.voucherNumber !== (delivery ? dnNo : context.invoiceNumber)) return null;
  return delivery ? { dnNo } : { invoiceNo: context.invoiceNumber };
}

function matches(source, tx) {
  if (!detailedDocumentLookup(source) || tx.id == null || !tx.challanNo) return false;
  const norm = normalizeDispatchText;
  const context = source.invoiceContext;
  const dispatchDate = String(tx.dispatchDate || '').slice(0, 10);
  const delivery = /delivery|^dn$/i.test(source.voucherTypeName || '');
  if (norm(tx.invoiceNo) !== norm(context.invoiceNumber)
    || norm(tx.dnNo) !== norm(context.challanNumbers[0])
    || !source.jobReference || Number(tx.jobCardNo) !== Number(source.jobReference)
    || !(Number(source.quantity) > 0) || Number(tx.dispatchQty) !== Number(source.quantity)
    || norm(tx.partyName) !== norm(source.partyName)
    || !/^\d{4}-\d{2}-\d{2}$/.test(dispatchDate)
    || (delivery ? dispatchDate !== source.voucherDate : dispatchDate > source.voucherDate)) return false;
  const serial = tx.serialNumber || tx.serialReference;
  if (serial && source.serialReference && String(serial) !== String(source.serialReference)) return false;
  // Item codes are item-scoped evidence, including on a uniquely enriched DN.
  // A category such as PRINTED SHEETS cannot establish product identity.
  const codes = [...new Set((source.detailedJsonMapping.evidence?.productCodeTexts || [])
    .flatMap(text => norm(text).match(/\b[a-z]+\d+[a-z0-9]*\b/g) || []))];
  const product = new Set(norm([tx.itemName, tx.itemCode].filter(Boolean).join(' ')).split(' '));
  return codes.length > 0 && codes.every(code => product.has(code));
}

export function reconcileDetailedDispatch(source, transactions, siblings = []) {
  const found = transactions.filter(tx => matches(source, tx));
  if (found.length !== 1 || siblings.some(other => matches(other, found[0]))) return null;
  return found[0];
}
