const fields = ['fileId', 'fileName', 'page', 'sourceRow', 'sectionLabel', 'sourceGroup', 'sourceParty', 'extractedQuantity', 'dateNeedsConfirmation', 'dateSourceText', 'sourceOperationMissing', 'operationConfirmedByReviewer', 'jobNumber', 'jobName', 'jobNameSearch', 'clientName', 'reference', 'sourceMachineName', 'shift', 'processType', 'colour', 'printSpec', 'workDate', 'quantity', 'unit', 'side', 'operator', 'jobCardNumber', 'jobCardKey', 'selectedOperationId', 'actualMachineId', 'remarks', 'localJobNumber', 'localReviewRemark', 'originalSource', 'rawText', 'rawHeaderText'];
export const groupIssueCodes = new Set(['job_no_missing', 'job_card_missing', 'job_number_match', 'operation_missing', 'machine_missing', 'lamination_machine']);
export function groupReviewBlock(row) {
  const number = Number(row.jobNumber);
  if (!(Number.isSafeInteger(number) && number > 0) && !String(row.jobName || '').trim()) return 'Save is blocked: Job No and job name are missing';
  if (!Number.isFinite(Number(row.quantity)) || Number(row.quantity) <= 0) return 'Save is blocked: quantity missing or invalid — individual review required';
  return null;
}
export function groupReviewKey(row) {
  const number = Number(row.jobNumber);
  const identity = Number.isSafeInteger(number) && number > 0 ? ['number', number] : ['name', String(row.jobName || '').trim().toLowerCase()];
  if (identity[0] === 'name' && !identity[1]) return null;
  return JSON.stringify([String(row.fileId || row.fileName || ''), identity, Number(row.jobCardNumber || row.autoReadiness?.suggestedJobCardNumber) || null]);
}
export function groupReviewSnapshot(row) {
  return JSON.stringify(fields.map(key => row[key] == null || row[key] === '' ? null : row[key]));
}
export function groupConfirmationValid(row) {
  return Boolean(row.groupConfirmation?.reviewer && row.groupConfirmation?.at && row.groupConfirmation.snapshot === groupReviewSnapshot(row));
}
export function groupReviewGroups(rows) {
  const groups = new Map();
  for (const row of rows) {
    if (row.status !== 'PENDING_REVIEW' || groupConfirmationValid(row) || row.attemptId || ['QUEUED', 'RUNNING'].includes(row.saveQueue?.status)) continue;
    const key = groupReviewKey(row);
    if (key === null) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return new Map([...groups].sort(([leftKey, left], [rightKey, right]) => right.length - left.length || leftKey.localeCompare(rightKey, undefined, { numeric: true })));
}
export function groupReviewHolds(problems, warnings = []) {
  return [...problems.filter(problem => problem.severity !== 'INFO' && !groupIssueCodes.has(problem.code)), ...warnings.map(reason => ({ code: 'erp_caution', reason }))];
}
