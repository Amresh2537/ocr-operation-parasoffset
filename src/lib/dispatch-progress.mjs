export const dispatchProgressFrom = '2026-04-01';

// Count canonical documents and current active lines, never repeated sync receipts.
export function dispatchProgressSummary(documentGroups, stateGroups) {
  const states = Object.fromEntries(stateGroups.map(row => [row._id || 'UNKNOWN', row.count]));
  const totalLines = stateGroups.reduce((sum, row) => sum + row.count, 0);
  const posted = states.POSTED || 0;
  const alreadyRecorded = states.ALREADY_RECORDED || 0;
  const forceClosed = states.FORCE_CLOSED || 0;
  const excluded = (states.REJECTED || 0) + (states.SOURCE_OPTIONAL || 0);
  const recorded = posted + alreadyRecorded;
  const review = states.REVIEW_REQUIRED || 0;
  const changed = states.SOURCE_CHANGED_AFTER_POST || 0;
  const errors = states.ERROR || 0;
  const pending = totalLines - recorded - excluded - forceClosed;
  const documents = documentGroups.reduce((sum, row) => sum + row.count, 0);
  const deliveryNotes = documentGroups.filter(row => /delivery|^dn$/i.test(row._id || '')).reduce((sum, row) => sum + row.count, 0);
  const dates = documentGroups.flatMap(row => [row.firstDate, row.lastDate]).filter(Boolean).sort();
  return {
    documents, deliveryNotes, otherVouchers: documents - deliveryNotes,
    totalLines, posted, alreadyRecorded, recorded, forceClosed, excluded, pending, review, changed, errors,
    awaitingProcessing: pending - review - changed - errors,
    reportOnlyLines: stateGroups.reduce((sum, row) => sum + (row.reportOnlyCount || 0), 0),
    recordedPercent: totalLines ? Math.round(recorded / totalLines * 100) : 0,
    firstVoucherDate: dates[0] || null, lastVoucherDate: dates.at(-1) || null,
    // Installed bridges do not send the full source index total. Unknown is not zero.
    sourceTotal: null, remainingToReceive: null,
  };
}

export function dispatchReceiptStatus(sync, checkedAt) {
  if (!sync?.status) return 'No sync batch recorded';
  const lastActivity = Math.max(...[sync.startedAt, sync.completedAt, sync.lastReceiptAt].map(value => Date.parse(value || '') || 0));
  const recent = lastActivity > 0 && Date.parse(checkedAt) - lastActivity < 5 * 60_000;
  if (sync.status === 'RECEIVING') return recent ? 'Receiving batch' : 'Batch unfinished · no recent receipt';
  if (sync.status === 'FAILED') return 'Latest batch failed';
  if (['RECORDED', 'EVALUATED'].includes(sync.status)) return 'Latest batch received';
  return 'Latest batch pending';
}
