export default function DispatchInvoiceContext({ context }) {
  if (!context) return null;
  const fields = [
    ['Job numbers', context.jobNumbers?.join(', ')], ['S.No', context.serialNumbers?.join(', ')],
    ['LOT', context.lotNumbers?.join(', ')], ['Buyer', context.buyer], ['Consignee', context.consignee],
    ['Buyer GSTIN', context.buyerGstin], ['PO', context.poNumber], ['Linked challans', context.challanNumbers?.join(', ')],
    ['Physical quantity', context.physicalQuantity ?? context.physicalQuantityCandidate], ['Physical unit', context.physicalUnit],
    ['DN quantity', context.linkedDnQuantity], ['Invoice total', context.invoiceTotal],
  ];
  return <section className="dispatch-invoice-context" aria-label="Invoice context">
    <h4>Invoice context</h4>
    <dl className="dispatch-source-meta">{fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value == null || value === '' ? 'Not available in this invoice' : value}</dd></div>)}</dl>
    <p>{context.quantityVerification === 'source_dn_quantity_match' ? 'Physical quantity matches the linked challan in the source data. ERP verification is separate.' : 'Physical quantity is a source candidate; linked challan verification is pending.'}</p>
    {context.jobNumbers?.length > 1 ? <p>Multiple jobs are recorded on this invoice. Check the item references before assigning a job.</p> : null}
    {context.jobNumbersNeedingConfirmation?.length ? <p role="alert">Job reference needs confirmation: {context.jobNumbersNeedingConfirmation.join(', ')}.</p> : null}
    {context.invoiceSummedQuantity != null ? <p>Invoice quantity sum: {context.invoiceSummedQuantity}. Includes charge quantities; use the physical quantity above for dispatch.</p> : null}
  </section>;
}
