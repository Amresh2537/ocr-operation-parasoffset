export function dispatchOrderLookupMessage(lookup) {
  if (!lookup) return 'Check ERP using the JC and S.No to find the matching dispatch order.';
  if (lookup.loading) return 'Looking up the ERP dispatch order for this JC and S.No...';
  if (lookup.error) return `ERP lookup failed: ${lookup.error}. Retry Check ERP before continuing.`;
  if (lookup.status === 'matched') return `ERP dispatch order #${lookup.matchedOrderId} found for this JC and S.No.`;
  if (lookup.status === 'order_not_found') return `FMS item verified for JC ${lookup.jobCardNo} / S.No ${lookup.serialNumber}. Manual dispatch order selection is optional. Save in ERP will prepare the required internal order from the verified FMS item and recheck before posting.`;
  if (lookup.status === 'ambiguous_orders') return 'Multiple ERP dispatch orders match this JC and S.No. Select the correct order or confirm the allocation.';
  if (lookup.status === 'ambiguous_fms_item') return 'Multiple FMS items match this JC and S.No. Verify the item identity in ERP.';
  if (lookup.status === 'serial_mismatch') return `Cannot post due to an S.No mismatch: entered S.No ${lookup.serialNumber}; ERP shows ${lookup.suggestedFmsItems.map(item => item.serialNumber).join(', ')} for the matching product on this JC. Please correct it here and recheck.`;
  if (lookup.status === 'fms_item_not_found') return 'No FMS item found for this JC and S.No in the voucher financial year. Check the references and date.';
  return lookup.orders?.length ? 'ERP orders found. Enter S.No to find the matching item.' : 'No orders returned for this JC. Enter S.No and check ERP to verify the item.';
}

export function dispatchHasMismatch(row, lookup) {
  const verifiedFms = lookup?.confirmed && lookup.fmsItem
    && Number(lookup.fmsItem.jobNo) === Number(lookup.jobCardNo) && Number(lookup.fmsItem.serialNumber) === Number(lookup.serialNumber);
  return ['serial_mismatch', 'fms_item_not_found'].includes(lookup?.status)
    || (row?.flags || []).some(flag => {
      if (flag.severity === 'visibility') return false;
      if (verifiedFms && flag.code === 'missing_dispatch_order' && ['matched', 'order_not_found'].includes(lookup.status)) return false;
      const oldPair = /S.No mismatch: JC (\d+) \/ S.No (\d+)/.exec(flag.reason || '');
      if (verifiedFms && flag.code === 'sno_discrepancy_doc_vs_erp' && oldPair
        && (Number(oldPair[1]) !== Number(lookup.jobCardNo) || Number(oldPair[2]) !== Number(lookup.serialNumber))) return false;
      return /mismatch|discrepancy|identity_conflict|sno_reuse|missing_dispatch_order/.test(flag.code);
    });
}

export function dispatchSaveFeedback(row, messages = [], lookup = null) {
  const issues = [...new Set(messages.filter(Boolean))].map(message => {
    const stale = /Cannot post due to an S.No mismatch: JC (\d+) \/ S.No (\d+)/.exec(message);
    return stale && lookup?.confirmed && lookup.fmsItem
      && (Number(stale[1]) !== Number(lookup.jobCardNo) || Number(stale[2]) !== Number(lookup.serialNumber))
      ? `Corrected references verified in FMS: JC ${lookup.jobCardNo} / S.No ${lookup.serialNumber}. Save these corrections and recheck.` : message;
  });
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
