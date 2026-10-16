import { groupConfirmationValid, groupIssueCodes } from './group-review.mjs';
import { normalizeProductionDate, productionDateNeedsConfirmation } from './production-date.mjs';
import { jobIdentityConflict, jobNumberMatch } from './job-number-review.mjs';
import { laminationSource } from './production-policy.mjs';

export const RESOLUTION_TTL = 5 * 60 * 1000;
const selectionFields = ['jobNumber', 'jobCardNumber', 'jobCardKey', 'jobName', 'clientName', 'selectedOperationId', 'processType', 'actualMachineId', 'sourceMachineName', 'quantity', 'unit', 'workDate', 'shift'];
// Same canonical serialization on server and client. This is an equality snapshot,
// not a client authorization token: only authenticated server code stamps evidence.
export function resolutionSnapshot(row) {
  return JSON.stringify(selectionFields.map(key => row[key] == null || row[key] === '' ? null : String(row[key])));
}
export function issue(code, title, reason, severity = 'BLOCK', extra = {}) {
  return { code, title, reason, severity, ...extra };
}
export const saveWarningIssue = problem => problem.code === 'qty_over_pending' || problem.code.startsWith('erp_warning_');
export function warningIssues(warnings = []) {
  return [...new Set(warnings)].map(reason => {
    let hash = 2166136261;
    for (const character of reason) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
    return issue(`erp_warning_${(hash >>> 0).toString(16)}`, 'ERP caution', reason, 'CONFIRM');
  });
}
export function rowIssues(row, { card, pendingQty, warnings = [], now = Date.now() } = {}) {
  const result = [];
  const original = { ...row, ...row.originalSource };
  if (row.attemptId || ['SENDING', 'VERIFICATION_REQUIRED'].includes(row.status)) return [issue('needs_verify', 'Verify ERP first', 'A write was attempted. Read ERP to verify its outcome; do not save again.')];
  if (row.status === 'DUPLICATE' || row.duplicateBlockedReason) return [issue('duplicate', 'Already entered', row.duplicateBlockedReason || row.error || 'This production row already exists.', 'BLOCK', { prior: row.duplicateEvidence || row.duplicate || null })];
  if (!Number(original.jobNumber) || !Number(row.jobNumber)) result.push(issue('job_no_missing', 'PDF Job No missing', 'Enter the source Job No, or choose an ERP JC yourself and confirm by name with a remark.', 'BLOCK', { nameScore: row.autoReadiness?.jobNameMatchScore ?? card?.nameScore }));
  if (!row.jobCardNumber) result.push(issue('job_card_missing', 'Choose a Job Card', 'Select an ERP Job Card after checking the source.'));
  if (jobIdentityConflict(row, card) || row.jobIdentityConflict) result.push(issue('job_identity_conflict', 'Name or party differs', 'Job No matches, but name or party differs. Explain the difference.', 'CONFIRM'));
  if (jobNumberMatch(row, card) || row.jobNumberMatchRequired) result.push(issue('job_number_match', 'Confirm Job No match', 'Check that the PDF number identifies the selected ERP JC.', 'CONFIRM'));
  const pending = pendingQty ?? (Number(row.erpPendingQuantity?.operationId) === Number(row.selectedOperationId) ? row.erpPendingQuantity?.pendingQty : null);
  if (pending != null && Number(row.quantity) > Number(pending)) result.push(issue('qty_over_pending', 'Quantity exceeds pending', `Qty ${row.quantity}, pending ${pending}, excess ${Number(row.quantity) - Number(pending)}`, 'CONFIRM', { pendingQty: Number(pending), excessQty: Number(row.quantity) - Number(pending) }));
  if (!row.selectedOperationId || row.sourceOperationMissing || row.operationAmbiguous || row.autoReadiness?.inferredOperation) result.push(issue('operation_missing', 'Choose operation', 'Select the correct ERP operation. A page suggestion still needs individual confirmation.'));
  if (!row.actualMachineId || !original.sourceMachineName || row.machineMismatch || (row.actualMachineName && row.sourceMachineName && row.actualMachineName.toLowerCase() !== row.sourceMachineName.toLowerCase())) result.push(issue('machine_missing', 'Check actual machine', 'Choose the ERP machine used. Check alias suggestions against the source.'));
  if (laminationSource(row) && Number(row.actualMachineId) !== 12) result.push(issue('lamination_machine', 'Lamination requires AUTO #12', 'Only AUTO LAMINATION machine #12 is allowed.'));
  if (row.shiftDefaulted || row.shiftDefaultedToDay || !original.shift) result.push(issue('shift_defaulted', 'Shift defaulted to Day', 'Check the source and choose Day or Night.', 'INFO'));
  const date = normalizeProductionDate(row.workDate);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
  if (!date) result.push(issue('date_missing', 'Set production date', 'Enter a valid date from the source.'));
  else if (date > today) result.push(issue('date_future', 'Future production date', 'Production date cannot be in the future. Correct the date.'));
  else if (row.dateNeedsConfirmation || productionDateNeedsConfirmation(row, { referenceDate: new Date(now) })) result.push(issue('date_odd', 'Check production date', 'The date is ambiguous or outside the recent date window. Confirm it from the source.', 'CONFIRM'));
  if (!(Number(row.quantity) > 0)) result.push(issue('quantity_invalid', 'Set quantity', 'Completed quantity must be greater than zero.'));
  return [...result, ...warningIssues(warnings)];
}
export function resolutionInputValid(problem, input, row) {
  if (!input?.confirmed || (!saveWarningIssue(problem) && String(input.remark || '').trim().length < 8)) return false;
  switch (problem.code) {
    case 'duplicate': case 'needs_verify': return false;
    case 'job_no_missing': return Boolean((input.action === 'enter_job_no' && Number(row.jobNumber) > 0) || (input.action === 'confirm_by_name' && row.jobName?.trim() && Number(row.jobCardNumber) > 0));
    case 'job_card_missing': return Number(row.jobCardNumber) > 0;
    case 'qty_over_pending': return input.override === true;
    case 'operation_missing': return Number(row.selectedOperationId) > 0;
    case 'machine_missing': return Number(row.actualMachineId) > 0;
    case 'lamination_machine': return Number(row.actualMachineId) === 12;
    case 'page_operation': return Boolean(row.processType?.trim());
    case 'quantity_invalid': return Number(row.quantity) > 0;
    case 'date_missing': case 'date_future': return Boolean(normalizeProductionDate(row.workDate) && row.workDate <= new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()));
    default: return true;
  }
}
export function stampResolutions(problems, inputs, row, actor, at = new Date()) {
  return problems.filter(problem => problem.severity !== 'INFO' || inputs.some(value => value.code === problem.code)).map(problem => {
    const input = inputs.find(value => value.code === problem.code);
    if (!resolutionInputValid(problem, input, row)) throw Object.assign(new Error(problem.reason), { reasonCode: problem.code, issues: problems });
    return { code: problem.code, title: problem.title, remark: String(input.remark || '').trim(), action: input.action || 'confirm', override: input.override === true, confirmed: true, reviewer: String(actor.id), reviewerName: actor.name || 'Unknown user (unverified)', at, snapshot: resolutionSnapshot(row), confirmedValues: Object.fromEntries(selectionFields.map(key => [key, row[key] ?? null])), ...(problem.pendingQty != null ? { pendingQty: problem.pendingQty } : {}) };
  });
}
export function resolutionValid(problem, resolution, row, now = Date.now()) {
  const age = now - new Date(resolution?.at).getTime();
  return Boolean(resolution?.reviewer && age >= 0 && (age < RESOLUTION_TTL || durableSourceResolution(resolution, row)) && resolution.snapshot === resolutionSnapshot(row) && resolutionInputValid(problem, resolution, row) && (problem.pendingQty == null || resolution.pendingQty === problem.pendingQty));
}
function durableSourceResolution(resolution, row) {
  if ((groupIssueCodes.has(resolution?.code) || (resolution?.code === 'job_identity_conflict' && row.jobIdentityResolution?.snapshot)) && groupConfirmationValid(row) && row.groupConfirmation.reviewer === resolution?.reviewer && new Date(row.groupConfirmation.at).getTime() === new Date(resolution?.at).getTime()) return true;
  const approval = row.sourceReviewApproval;
  return Boolean(row.reviewed && approval?.reviewer === resolution?.reviewer && approval.snapshot === resolutionSnapshot(row)
    && resolution?.code !== 'qty_over_pending' && !resolution?.code?.startsWith('erp_warning_')
    && approval.snapshot === resolution?.snapshot && approval.at && new Date(approval.at).getTime() === new Date(resolution?.at).getTime());
}
export function unresolvedIssues(row, problems, now = Date.now()) {
  const stale = (row.issueResolutions || []).some(value => value.snapshot !== resolutionSnapshot(row) || !Number.isFinite(new Date(value.at).getTime()) || (now - new Date(value.at).getTime() >= RESOLUTION_TTL && !durableSourceResolution(value, row)) || now < new Date(value.at).getTime());
  const unresolved = problems.filter(problem => problem.severity !== 'INFO' && !(row.issueResolutions || []).some(value => value.code === problem.code && resolutionValid(problem, value, row, now)));
  return stale ? [...unresolved, issue('resolution_stale', 'Review changed or expired values', 'The row changed or its confirmation expired. Review the current selection and add a fresh remark.')] : unresolved;
}
export function confirmedByName(row, now = Date.now()) {
  return (row.issueResolutions || []).some(value => value.code === 'job_no_missing' && value.action === 'confirm_by_name' && resolutionValid(issue('job_no_missing'), value, row, now));
}
export function resolutionLines(row) {
  return (row.resolutionHistory || []).map(value => `${value.title || value.code} resolved by ${value.reviewerName || 'Unknown user (unverified)'} on ${new Date(value.at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}: ${value.remark}`);
}
