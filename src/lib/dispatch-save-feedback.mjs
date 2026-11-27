export function dispatchOrderLookupMessage(lookup) {
  if (!lookup) return 'Check ERP using the JC and S.No to find the matching dispatch order.';
  if (lookup.loading) return 'Looking up the ERP dispatch order for this JC and S.No...';
  if (lookup.error) return `ERP lookup failed: ${lookup.error}. Retry Check ERP before continuing.`;
  if (lookup.status === 'matched') return `ERP dispatch order #${lookup.matchedOrderId} found for this JC and S.No.`;
  if (lookup.status === 'order_not_found') return `No matching dispatch order found for JC ${lookup.jobCardNo} / S.No ${lookup.serialNumber}. Please create dispatch order first in ERP, then click Check ERP.`;
  if (lookup.status === 'ambiguous_orders') return 'Multiple ERP dispatch orders match this JC and S.No. Select the correct order or confirm the allocation.';
  if (lookup.status === 'ambiguous_fms_item') return 'Multiple FMS items match this JC and S.No. Verify the item identity in ERP.';
  if (lookup.status === 'serial_mismatch') return `Cannot post due to an S.No mismatch: entered S.No ${lookup.serialNumber}; ERP shows ${lookup.suggestedFmsItems.map(item => item.serialNumber).join(', ')} for the matching product on this JC. Please correct it here and recheck.`;
  if (lookup.status === 'fms_item_not_found') return 'No FMS item found for this JC and S.No in the voucher financial year. Check the references and date.';
  return lookup.orders?.length ? 'ERP orders found. Enter S.No to find the matching item.' : 'No orders returned for this JC. Enter S.No and check ERP to verify the item.';
}

export function dispatchHasMismatch(row, lookup) {
  return ['serial_mismatch', 'fms_item_not_found'].includes(lookup?.status)
    || (row?.flags || []).some(flag => flag.severity !== 'visibility' && /mismatch|discrepancy|identity_conflict|sno_reuse|missing_dispatch_order/.test(flag.code));
}

export function dispatchSaveFeedback(row, messages = [], lookup = null) {
  const issues = [...new Set(messages.filter(Boolean))];
  const missingOrder = issues.some(message => /unique ERP dispatch order|No ERP dispatch order|missing_dispatch_order/i.test(message));
  return {
    issues: missingOrder ? issues.map(message => /unique ERP dispatch order|No ERP dispatch order|missing_dispatch_order/i.test(message)
      ? lookup ? dispatchOrderLookupMessage(lookup) : `Check the ERP dispatch order for JOB ${row?.jobReference || 'not supplied'} / S.No ${row?.serialReference || 'not supplied'}.`
      : message) : issues,
    nextStep: missingOrder
      ? `${dispatchOrderLookupMessage(lookup)}${lookup?.status === 'matched' ? ' Click Save in ERP to validate the selected order and save.' : ''}`
      : 'Correct the required references below and click Save in ERP. Verify quantity corrections against the original document; a review note is optional. Buyer, date and product corrections must come from the original source document.',
  };
}
