import { dispatchSourceReferences } from '../../bridge/dispatch-references.mjs';
import { dispatchPartyKey } from './dispatch-party-name.mjs';
import { fmsEntriesForVoucherYear } from './dispatch-fiscal-year.mjs';
import { fiscalStart } from './dispatch-fiscal-year.mjs';

export const linkedFamilyReferences = row => [...new Set(String(dispatchSourceReferences(row).linkedDnNos || '').split(/[\s,]+/).filter(Boolean))];
const text = value => String(value || '').normalize('NFKC').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
// Preserve every issue/date/edition number. Only the observed WEEKLY spelling
// and wrapped word order are normalized; no fuzzy product selection is used.
const title = value => text(String(value || '').split(/\?{2,}/)[0]).replace(/\bWEKLY\b/g, 'WEEKLY').split(/\s+/).sort().join(' ');
const sources = rows => rows.map(row => dispatchSourceReferences({ ...row, linkedInvoiceMatch: undefined }));
const active = row => row.sourcePresent !== false && !['FORCE_CLOSED', 'REJECTED','SOURCE_CANCELLED','SOURCE_REMOVED','SOURCE_CHANGED_AFTER_POST'].includes(row.processingState);
export function sameChallanInvoiceDelivery(invoice, note) {
  const days = (Date.parse(invoice.voucherDate) - Date.parse(note.voucherDate)) / 86400000;
  return active(invoice) && active(note) && invoice.companyKey === note.companyKey
    && invoice.quantityRole === 'physical_item' && note.quantityRole === 'physical_item'
    && invoice.voucherGuid !== note.voucherGuid
    && !/delivery|^dn$/i.test(invoice.voucherTypeName || '') && /delivery|^dn$/i.test(note.voucherTypeName || '')
    && Boolean(invoice.partyName) && dispatchPartyKey(invoice.partyName) === dispatchPartyKey(note.partyName)
    && Boolean(invoice.challanNo) && text(invoice.challanNo) === text(note.challanNo)
    && Boolean(invoice.jobReference) && String(invoice.jobReference) === String(note.jobReference)
    && Boolean(invoice.serialReference) && String(invoice.serialReference) === String(note.serialReference)
    && Number(invoice.quantity) > 0 && Number(invoice.quantity) === Number(note.quantity)
    && Boolean(invoice.description || invoice.itemName) && text(invoice.description || invoice.itemName) === text(note.description || note.itemName)
    && Boolean(invoice.unit) && text(invoice.unit) === text(note.unit)
    && days >= 0 && fiscalStart(invoice.voucherDate) === fiscalStart(note.voucherDate);
}
export function linkedFamilyMemberSnapshot(row) {
  const current = dispatchSourceReferences({ ...row, linkedInvoiceMatch: undefined });
  return JSON.stringify(['voucherGuid','voucherNumber','voucherTypeName','voucherDate','partyName','itemName','description','quantity','unit',
    'rate','amount','jobReference','serialReference','challanNo','linkedDnNos'].map(key => String(current[key] ?? ''))
    .concat(JSON.stringify(row.overrides?.quantitySplits || [])));
}

// Narrow automatic inference: one invoice product, fully referenced DNs, exact
// combined quantity and a unique same-year FMS product with the printed title.
export function planLinkedInvoiceFamily(invoiceRows, deliveryRows, entries) {
  const invoices = sources(invoiceRows.filter(row => row.quantityRole !== 'charge_only'));
  if (invoices.length !== 1) return null;
  const invoice = invoices[0], refs = linkedFamilyReferences(invoice);
  if (!refs.length || refs.length > 20 || !active(invoice) || !(Number(invoice.quantity) > 0)) return null;
  const notes = sources(deliveryRows.filter(row => row.quantityRole !== 'charge_only'));
  if (notes.length !== refs.length || refs.some(ref => notes.filter(row => row.voucherNumber === ref).length !== 1)) return null;
  const invoiceTitle = String(invoice.description || '').split(/\r?\n/)[0] || invoice.itemName;
  const candidates = fmsEntriesForVoucherYear(entries, invoice.voucherDate).filter(entry =>
    Number(entry.id) > 0 && Number(entry.jobCardId) > 0 && Number(entry.jobNo) > 0 && Number(entry.serialNumber) > 0
    && text(entry.itemName) === text(invoiceTitle) && dispatchPartyKey(entry.partyName) === dispatchPartyKey(invoice.partyName)
    && Number(entry.qty) === Number(invoice.quantity));
  if (candidates.length !== 1) return null;
  const target = candidates[0];
  const family = [invoice, ...notes];
  if (family.some(row => !active(row) || !row.sourceFingerprint || row.companyKey !== invoice.companyKey
    || dispatchPartyKey(row.partyName) !== dispatchPartyKey(invoice.partyName)
    || (row.jobReference && Number(row.jobReference) !== Number(target.jobNo))
    || (row.serialReference && Number(row.serialReference) !== Number(target.serialNumber))
    || (row.unit && invoice.unit && text(row.unit) !== text(invoice.unit)))) return null;
  if (notes.some(row => !/delivery|^dn$/i.test(row.voucherTypeName || '') || !(Number(row.quantity) > 0)
    || !row.voucherDate || row.voucherDate > invoice.voucherDate || title(row.description || row.itemName) !== title(invoiceTitle))) return null;
  if (Math.abs(notes.reduce((sum, row) => sum + Number(row.quantity), 0) - Number(invoice.quantity)) > 0.000001) return null;
  const challans = value => [...new Set(String(value || '').split(/[,;\s]+/).filter(Boolean))].sort();
  const invoiceChallans = challans(invoice.challanNo), noteChallans = [...new Set(notes.flatMap(row => challans(row.challanNo)))].sort();
  if (!invoiceChallans.length || notes.some(row => !challans(row.challanNo).length)
    || JSON.stringify(invoiceChallans) !== JSON.stringify(noteChallans)) return null;
  return { invoiceGuid: invoice.voucherGuid, invoiceNumber: invoice.voucherNumber, references: refs,
    jobCardNo: String(target.jobNo), serialReference: String(target.serialNumber), fmsItemId: Number(target.id),
    itemName: target.itemName, totalQuantity: Number(invoice.quantity),
    members: family.map(row => ({ id: String(row._id || row.id), voucherGuid: row.voucherGuid, sourceFingerprint: row.sourceFingerprint,
      sourceSnapshot: linkedFamilyMemberSnapshot(row) })) };
}
