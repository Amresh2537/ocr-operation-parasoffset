// Only explicit JSON page metadata propagates. Machine/file names are not proof.
export function propagatePageOperations(document) {
  const headers = new Map((document.pageHeaders || []).map(header => [Number(header.page), header.processType || header.operation || null]));
  const pageOperations = document.pageOperations || {};
  return (document.entries || []).map(row => {
    const operation = row.processType || headers.get(row.page) || pageOperations[row.page] || null;
    return { ...row, processType: operation, sourceOperationMissing: !operation, processSource: row.processType ? 'json-row' : operation ? 'json-page' : 'missing' };
  });
}

export function sourceOperationMissing(entry) {
  if (entry?.operationExplicit === false) return true;
  if (entry?.sourceOperationMissing !== undefined) return entry.sourceOperationMissing;
  // These source locations were explicitly marked missing in the supplied JSON.
  // The old post-press extraction guessed FITTING; keep it unconfirmed without
  // changing that protected/skipped document's stored rows.
  if (entry?.page === 2 && ['post press (2).pdf', 'binding (4).pdf'].includes(entry?.fileName)) return true;
  return !String(entry?.processType || '').trim();
}
export function operationSelectionRequired(entry) {
  return sourceOperationMissing(entry) && (!entry?.selectedOperationId || !entry?.operationConfirmedByReviewer);
}

export const READINESS_VERSION = 14;
export function sourceProcessLabel(entry) {
  if (sourceOperationMissing(entry)) return entry.operationConfirmedByReviewer ? `Manual ERP: ${entry.operationName || 'selected operation'}` : 'Operation missing';
  return entry.processType || 'Operation missing';
}
