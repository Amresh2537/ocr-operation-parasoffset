// Keep detailed matching evidence in the audit log; give reviewers the problem
// and next action in plain language, including the values they must compare.
export function dispatchDuplicateConflictMessage(source, transactions = []) {
  if (!transactions.length) return 'ERP reports an existing entry, but its transaction details could not be verified. Check the ERP entry before saving again.';
  const invoices = [...new Set(transactions.map(row => String(row.invoiceNo || '').trim()).filter(Boolean))];
  const otherInvoices = invoices.filter(invoice => invoice !== String(source.voucherNumber || '').trim());
  const details = transactions.filter(row => String(row.invoiceNo || '').trim() === String(source.voucherNumber || '').trim())
    .slice(0, 5).map(row => `${row.itemName || 'Product missing'}, JC ${row.jobCardNo || 'missing'}, quantity ${row.dispatchQty ?? 'missing'}`);
  return [
    otherInvoices.length ? `Challan ${source.challanNo || 'reference'} is also used on ERP invoice ${otherInvoices.join(', ')}. Verify the challan against the original document.` : '',
    details.length ? `Existing items on invoice ${source.voucherNumber}: ${details.join('; ')}.` : '',
    'The selected item has not been verified as already saved. Reconcile the existing records before submitting it.',
  ].filter(Boolean).join(' ');
}

export function dispatchUserMessage(message) {
  const text = String(message || '');
  const serial = /Cannot post due to an S.No mismatch: JC (\d+) \/ S.No (\d+)/.exec(text);
  if (serial) return `JC ${serial[1]} and S.No ${serial[2]} do not match in ERP. Check the product and correct the JC or S.No here.`;
  if (/^No verified ERP item could be resolved/.test(text)) return 'Item not matched in ERP. Check JC, S.No, buyer and product. A dispatch order is optional.';
  if (/^The same S.No, job and quantity appear/.test(text)) return 'This item and quantity also appear on another delivery document. Check whether it is the same delivery before saving again.';
  if (/^The ERP duplicate response could not be tied/.test(text)) return 'ERP reports an existing entry. Verify it before saving again.';
  const existing = /^Invoice (.*?), JOB .*? already has ERP transaction #(\d+)(?: \/ DN ([^.]+))?\./.exec(text);
  if (existing) {
    const product = /Source product (.*?); ERP product (.*?)\./.exec(text);
    const buyer = /Source buyer (.*?); ERP party (.*?)\./.exec(text);
    if (product) return `Invoice ${existing[1]} already exists in ERP, but the product is different. Tally: ${product[1]}. ERP: ${product[2]}. Check the existing entry; do not save another dispatch.`;
    if (buyer) return `Invoice ${existing[1]} already exists in ERP, but the buyer is different. Tally: ${buyer[1]}. ERP: ${buyer[2]}. Check the existing entry.`;
    const challan = /Source challan (.*?); ERP challan (.*?)\./.exec(text);
    return `Invoice ${existing[1]} already exists in ERP${existing[3] ? ` against DN ${existing[3]}` : ''}.${challan ? ` Challan number differs: Tally ${challan[1]}, ERP ${challan[2]}.` : ''} Check the existing entry; do not dispatch again.`;
  }
  return text;
}

export function dispatchUserMessages(messages) {
  const simple = [...new Set((messages || []).filter(Boolean).map(dispatchUserMessage))];
  return simple.filter(message => !message.startsWith('Item not matched in ERP.')
    || !simple.some(other => /^JC \d+ and S.No \d+ do not match/.test(other)));
}

export function dispatchSaveIssueTitle(messages, fallback = 'Could not save in ERP') {
  const simple = dispatchUserMessages(messages);
  if (simple.some(message => message.startsWith('Dispatch already saved in ERP:')))
    return 'Dispatch already saved - check billing';
  if (simple.some(message => /^Invoice .+ already exists in ERP/.test(message)))
    return 'Already in ERP - check details';
  return fallback;
}
