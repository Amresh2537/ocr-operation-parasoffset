import { dispatchDocumentIdentity } from './dispatch-document-identity.mjs';
import { fiscalStart } from './dispatch-fiscal-year.mjs';
import { dispatchPartyKey } from './dispatch-party-name.mjs';

const key = value => String(value || '').trim().toUpperCase();
const product = row => key(String(row.description || row.itemName || '').split(/\r?\n/)[0]).replace(/\s+/g, ' ');

export function sameDeliverySource(left, right) {
  const a = dispatchDocumentIdentity(left), b = dispatchDocumentIdentity(right);
  return a.delivery && b.delivery && a.dnNo && key(a.dnNo) === key(b.dnNo)
    && left.companyKey === right.companyKey && fiscalStart(left.voucherDate) !== null && fiscalStart(left.voucherDate) === fiscalStart(right.voucherDate)
    && dispatchPartyKey(left.partyName) && dispatchPartyKey(left.partyName) === dispatchPartyKey(right.partyName)
    && product(left) && product(left) === product(right)
    && String(left.jobReference || '') === String(right.jobReference || '')
    && String(left.serialReference || '') === String(right.serialReference || '')
    && Number(left.quantity) > 0 && Number(left.quantity) === Number(right.quantity);
}

// Equal JC/S.No/quantity can be two real partial deliveries. Distinguish them
// using both business DN and explicit challan identity; capacity and ERP
// duplicate/readback checks still run before either delivery can be posted.
export function distinctDeliveryDocuments(left, right) {
  const a = dispatchDocumentIdentity(left), b = dispatchDocumentIdentity(right);
  const year = fiscalStart(left.voucherDate);
  return a.delivery && b.delivery && year !== null && year === fiscalStart(right.voucherDate)
    && a.explicitTransactionKey && b.explicitTransactionKey
    && Boolean(a.dnNo && b.dnNo) && key(a.dnNo) !== key(b.dnNo)
    && !/^0+(?:\.0+)?$/.test(a.transactionKey) && !/^0+(?:\.0+)?$/.test(b.transactionKey)
    && key(a.transactionKey) !== key(b.transactionKey);
}
