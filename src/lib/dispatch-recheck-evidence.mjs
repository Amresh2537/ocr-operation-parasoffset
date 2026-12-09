import { effectiveDispatchSource } from './dispatch-effective-source.mjs';
import { fmsEntriesForVoucherYear } from './dispatch-fiscal-year.mjs';
import { dispatchPartyKey } from './dispatch-party-name.mjs';

const text = value => String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toUpperCase();
const postingPartyMatches = (left, right) => Boolean(dispatchPartyKey(left) && dispatchPartyKey(left) === dispatchPartyKey(right));

// A missing export field does not erase an explicitly reviewed document number
// independently retained on the invoice header. Nonblank revisions still hold.
export function reviewedBlankChallan(row, conflict) {
  if (conflict.field !== 'challanNo' || text(conflict.incoming)) return false;
  const override = row.overrides;
  const chosen = override?.values?.challanNo;
  const header = row.invoiceContext?.dispatchDocumentNumber || row.dispatchDocumentNumber;
  return Boolean(override?.by?.userId && override.note?.trim() && text(chosen) && text(header)
    && text(chosen) === text(header) && text(chosen) === text(conflict.existing));
}

export function onlyReviewedBlankChallanConflicts(row) {
  const evidence = row.tallySheetEvidence;
  return Boolean(evidence?.conflicts?.length && !evidence.reason && !evidence.references?.allocationRequired
    && evidence.conflicts.every(conflict => reviewedBlankChallan(row, conflict)));
}

// Recognize a previously approved legacy physical invoice through a fresh,
// unique fiscal-year FMS item. This supplies no payload or posting permission.
export function legacyInvoiceRecheck(source, transactions, entries) {
  source = effectiveDispatchSource(source);
  if (/delivery|return|^dn$/i.test(source.voucherTypeName || '') || source.linkedDnNos
    || source.overrides?.quantitySplits?.length || !(Number(source.quantity) > 0)) return null;
  const job = Number(source.jobReference || source.jobCardNo), serial = Number(source.serialReference);
  if (!(job > 0) || !(serial > 0) || !source.partyName) return null;
  // Price annotations do not change a registered book title. No edition,
  // issue, product number or other title token is discarded.
  const title = value => text(String(value || '').replace(/\s*\(MRP\s*(?:RS\.?|₹)?\s*\d+(?:\.\d+)?\s*\/?-?\s*\)\s*$/i, ''));
  const printed = title(String(source.description || '').split(/\r?\n/)[0] || source.itemName);
  const targets = fmsEntriesForVoucherYear(entries, source.voucherDate).filter(entry =>
    Number(entry.jobNo) === job && Number(entry.serialNumber) === serial && Number(entry.id) > 0 && Number(entry.jobCardId) > 0
    && postingPartyMatches(source.partyName, entry.partyName) && title(entry.itemName) === printed);
  if (targets.length !== 1) return null;
  const target = targets[0];
  const found = transactions.filter(tx => tx.id != null && tx.dispatchType === 'Invoice'
    && text(tx.invoiceNo) === text(source.voucherNumber) && text(tx.challanNo) === text(source.challanNo)
    && Number(tx.jobCardNo) === job && (tx.jobCardId == null || Number(tx.jobCardId) === Number(target.jobCardId))
    && (!(tx.serialNumber || tx.serialReference) || Number(tx.serialNumber || tx.serialReference) === serial)
    && postingPartyMatches(source.partyName, tx.partyName) && title(tx.itemName) === printed
    && Number(tx.dispatchQty) === Number(source.quantity) && Number(tx.effectiveQty) === Number(source.quantity)
    && String(tx.dispatchDate || '').slice(0, 10) === source.voucherDate);
  return found.length === 1 ? found[0] : null;
}
