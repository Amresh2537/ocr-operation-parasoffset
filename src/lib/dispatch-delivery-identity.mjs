import { dispatchDocumentIdentity } from './dispatch-document-identity.mjs';
import { fiscalStart } from './dispatch-fiscal-year.mjs';

const key = value => String(value || '').trim().toUpperCase();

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
