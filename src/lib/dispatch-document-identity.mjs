const text = value => String(value ?? '').trim();
export function dispatchDocumentIdentity(source) {
  const delivery = /delivery|^dn$/i.test(source.voucherTypeName || '') || source.dispatchType === 'Delivery Note';
  const documentNumber = delivery ? text(source.deliveryNoteNo || source.dnNo || source.voucherNumber)
    : text(source.invoiceNo || source.voucherNumber);
  const printed = text(source.challanNo);
  const dispatchDocument = text(source.dispatchDocumentNumber || source.invoiceContext?.dispatchDocumentNumber);
  // POPL identifies the business delivery note. ERP's required challanNo is
  // a transaction key, which may differ from that delivery-note reference.
  const businessDn = printed && (printed === documentNumber && delivery || /^POPL\//i.test(printed));
  const explicitKey = text(source.erpChallanNo) || (!businessDn ? printed : '') || dispatchDocument;
  const transactionKey = explicitKey || documentNumber;
  return { delivery, documentNumber, invoiceNo: delivery ? '' : documentNumber, dnNo: delivery ? documentNumber : '', transactionKey, explicitTransactionKey: Boolean(explicitKey) };
}
