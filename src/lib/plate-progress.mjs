export function plateRowDone(record, row) {
  return record?.erpStatus === 'saved' && record?.status === 'approved'
    || record?.erpResults?.some(result => result.rowId === row.rowId && ['saved', 'skipped'].includes(result.status)) || false;
}
export function plateRowApproved(record, row) {
  return record?.status === 'approved' || record?.approvedRowIds?.includes(row.rowId) || false;
}
export function plateVisibleRows(record, view = 'registers') {
  return (record?.rows || []).filter(row => view === 'saved' ? plateRowDone(record, row) : !plateRowDone(record, row));
}
export function mergePlateResults(previous, results) {
  const merged = new Map((previous || []).map(result => [result.rowId, result]));
  for (const result of results) {
    if (!['saved', 'skipped'].includes(merged.get(result.rowId)?.status)) merged.set(result.rowId, result);
  }
  return [...merged.values()];
}
export function plateProgressStatus(rows, results) {
  if (rows.every(row => results.some(result => result.rowId === row.rowId && ['saved', 'skipped'].includes(result.status)))) return 'saved';
  if (results.some(result => result.status === 'unknown')) return 'unknown';
  return results.some(result => ['saved', 'skipped'].includes(result.status)) ? 'partial' : 'failed';
}
