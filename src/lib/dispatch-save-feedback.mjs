export function dispatchSaveFeedback(row, messages = []) {
  const issues = [...new Set(messages.filter(Boolean))];
  const missingOrder = issues.some(message => /unique ERP dispatch order|No ERP dispatch order|missing_dispatch_order/i.test(message));
  return {
    issues: missingOrder ? issues.map(message => /unique ERP dispatch order|No ERP dispatch order|missing_dispatch_order/i.test(message)
      ? `ERP dispatch order is missing or could not be uniquely matched for JOB ${row?.jobReference || 'not supplied'} / S.No ${row?.serialReference || 'not supplied'}.`
      : message) : issues,
    nextStep: missingOrder
      ? 'Check the JOB below and select its existing ERP dispatch order. If ERP has no order for this product, create the correct dispatch order in ERP first, then check again.'
      : 'Correct the required references below and click Save in ERP. A quantity correction needs the original document and a review note. Buyer, date and product corrections must come from the original source document.',
  };
}
