// Broad customer candidates are useful matching evidence, not selectable
// orders for a different JC or for an unverified S.No.
export function dispatchOrderOptions(row, fix, lookup) {
  const job = String(fix.jobCardNo || '').trim();
  const serial = String(fix.serialReference || '').trim();
  if (!/^\d+$/.test(job) || Number(job) <= 0) return [];
  if (lookup && (lookup.loading || lookup.error || lookup.lineId !== row?.id
    || Number(lookup.jobCardNo) !== Number(job) || String(lookup.serialNumber || '').trim() !== serial
    || lookup.voucherDate !== row?.voucherDate || lookup.partyName !== row?.partyName)) return [];
  if (serial && (!lookup || !['matched', 'ambiguous_orders'].includes(lookup.status))) return [];
  const candidates = lookup ? lookup.orders : row?.candidateOrders || [];
  const allocation = row?.serialAllocation;
  const sameAllocation = allocation && Number(job) === Number(allocation.jobNo) && Number(serial) === Number(allocation.serialNumber);
  const seen = new Set();
  return (candidates || []).filter(order => {
    if (order.id == null || Number(order.jobCardNo) !== Number(job) || seen.has(String(order.id))) return false;
    seen.add(String(order.id));
    return !sameAllocation || !allocation.excludedOrders?.some(excluded => String(excluded.id) === String(order.id));
  });
}
