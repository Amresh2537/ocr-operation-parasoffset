export function dispatchBuyerConfirmationOption(row, fix = {}) {
  if (!row || row.erpTransactionId || !['UNPROCESSED', 'REVIEW_REQUIRED', 'READY_TO_POST', 'ERROR'].includes(row.processingState)
    || !(row.flags || []).some(flag => flag.code === 'party_name_mismatch' && flag.severity === 'block')) return null;
  const job = fix.jobCardNo || row.overrides?.values?.jobCardNo || row.jobReference;
  const selected = fix.orderId || row.overrides?.values?.orderId;
  const candidates = (row.proposedPayloads || []).filter(payload => Number(payload.dispatchOrderId) > 0 && payload.partyName
    && Number(payload.jobCardNo) === Number(job) && (!selected || Number(payload.dispatchOrderId) === Number(selected)));
  if (candidates.length !== 1) return null;
  return { orderId: Number(candidates[0].dispatchOrderId), partyName: candidates[0].partyName };
}
