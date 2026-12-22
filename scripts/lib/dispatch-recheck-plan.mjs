const open = new Set(['UNPROCESSED', 'REVIEW_REQUIRED', 'READY_TO_POST', 'ERROR']);
export const isDeliveryRecheck = row => /delivery|^dn$/i.test(row.voucherTypeName || '');
export const currentRecheckResults = (results, codeRevision) => results.filter(result => result.codeRevision === codeRevision);
export function recheckSkipReason(row, original) {
  if (row.sourcePresent !== true) return 'SOURCE_NOT_ACTIVE';
  if (row.attemptId || row.erpTransactionId) return 'EXISTING_WRITE_OR_ERP_ID';
  if (!open.has(row.processingState)) return 'STATE_REQUIRES_SEPARATE_RECONCILIATION';
  if (row.quantityRole === 'charge_only') return 'CHARGE_CONTEXT_ONLY';
  if (original && (String(row.sourceFingerprint || '') !== String(original.sourceFingerprint || '')
    || String(row.sourceAlterId || '') !== String(original.sourceAlterId || '')))
    return 'SOURCE_CHANGED_SINCE_RECHECK_STARTED';
  return null;
}

export function buildRecheckPlan(rows) {
  const groups = new Map(), skipped = [];
  for (const row of rows) {
    const reason = recheckSkipReason(row);
    if (reason) { skipped.push({ id: String(row._id), invoice: row.voucherNumber, state: row.processingState, reason }); continue; }
    const key = JSON.stringify([row.companyKey, row.voucherGuid]);
    if (!groups.has(key)) groups.set(key, { companyKey: row.companyKey, voucherGuid: row.voucherGuid,
      voucherNumber: row.voucherNumber, voucherTypeName: row.voucherTypeName, voucherDate: row.voucherDate, lines: [] });
    groups.get(key).lines.push({ id: String(row._id), sourceFingerprint: row.sourceFingerprint, sourceAlterId: row.sourceAlterId });
  }
  const queue = [...groups.values()].sort((a, b) => Number(isDeliveryRecheck(b)) - Number(isDeliveryRecheck(a))
    || String(a.voucherDate).localeCompare(String(b.voucherDate)) || String(a.voucherGuid).localeCompare(String(b.voucherGuid)));
  return { queue, skipped };
}

export function installRecheckReadOnlyHttpGuard() {
  const original = globalThis.fetch;
  const stats = { getRequests: 0, blockedWriteRequests: 0 };
  globalThis.fetch = async (input, options) => {
    const method = String(options?.method || input?.method || 'GET').toUpperCase();
    if (!['GET', 'HEAD'].includes(method)) {
      stats.blockedWriteRequests++;
      throw Object.assign(Error('Bulk recheck blocks ERP HTTP writes.'), { code: 'RECHECK_ERP_WRITE_BLOCKED' });
    }
    stats.getRequests++;
    return original(input, options);
  };
  return { stats, restore: () => { globalThis.fetch = original; } };
}
