import { savedUserLabel } from "./saved-user-display.mjs";
import { sourceShift } from "./production-policy.mjs";
export const normalizeShift = value => /^(day|night)$/i.test(String(value || '').trim()) ? /^night$/i.test(String(value).trim()) ? 'Night' : 'Day' : null;
export const localShift = row => normalizeShift(row.shift) || sourceShift(row) || 'Day';
export function completionShift(row) {
  const values = [normalizeShift(row.shift), normalizeShift(row.shiftName)];
  const remarks = String(row.remarks || '');
  for (const match of remarks.matchAll(/\bShift\s*[:=]\s*(Day|Night)\b|\bPage\s+\d+\s+(Day|Night)\s+Row\b/gi)) values.push(normalizeShift(match[1] || match[2]));
  const shifts = [...new Set(values.filter(Boolean))];
  return shifts.length === 1 ? shifts[0] : null;
}
export function findMongoDuplicate(rows, candidate) {
  return rows.find(row => productionDuplicateKey(row) === productionDuplicateKey(candidate)) || null;
}
export function productionWorkDate(value) {
  const day = value instanceof Date ? value.toISOString().slice(0, 10) : String(value || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const parsed = new Date(`${day}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day ? day : null;
}
export function productionDuplicateKey(entry) {
  const values = [entry.jobCardNumber, entry.selectedOperationId || entry.operationId, entry.quantity ?? entry.completedQty];
  if (values.some(value => value == null || String(value).trim() === '' || !Number.isFinite(Number(value)) || Number(value) <= 0)) return null;
  const date = productionWorkDate(entry.workDate);
  return date ? [...values.map(value => String(Number(value))), date, localShift(entry)].join('|') : null;
}

// This list is fetched from the selected operation's detail endpoint. Optional
// IDs, when supplied by ERP, must agree with that scoped operation and JC.
export function findErpDuplicate(completions, candidate) {
  const key = productionDuplicateKey(candidate);
  if (!key) return null;
  const matches = (completions || []).filter(completion => {
    if (Number(completion.completedQty) !== Number(candidate.quantity)) return false;
    if (completion.operationId != null && Number(completion.operationId) !== Number(candidate.selectedOperationId)) return false;
    if (completion.jobCardNumber != null && Number(completion.jobCardNumber) !== Number(candidate.jobCardNumber)) return false;
    const date = productionWorkDate(completion.workDate);
    if (date && date !== productionWorkDate(candidate.workDate)) return false;
    const shift = completionShift(completion);
    return !shift || shift === localShift(candidate);
  });
  const definite = matches.find(row => completionShift(row) && productionWorkDate(row.workDate));
  const found = definite || matches[0];
  return found ? { ...found, duplicateShift: completionShift(found), duplicateShiftUnverified: !completionShift(found), duplicateDateUnverified: !productionWorkDate(found.workDate) } : null;
}

export function duplicateMessage(completion, candidate = {}) {
  const when = completion.savedAt || completion.createdAt || completion.recordedAt || completion.workDate || 'unverified date';
  const date = when instanceof Date ? when.toISOString() : String(when);
  const user = savedUserLabel({ savedByDisplayName: completion.savedByDisplayName || completion.createdByName || completion.userName, savedBy: completion.savedBy || completion.createdBy || completion.recordedBy || completion.userId || completion.reviewedBy });
  const reference = completion.completionId || completion.id || (completion.trialCompletionId ? `trial ${completion.trialCompletionId}` : 'unverified');
  const rowReference = completion._id ? ` Row ID: ${completion._id}${completion.fileName ? ` (${completion.fileName} · Page ${completion.page || '?'} · ${completion.sourceRow || 'row unknown'})` : ''}.` : '';
  const shift = completion.duplicateShift || completionShift(completion) || localShift(completion);
  const note = candidate.shiftDefaultedToDay || (!normalizeShift(candidate.shift) && !sourceShift(candidate)) ? ' Shift defaulted to Day; reviewer may change shift after checking the source.' : '';
  if (completion._id && completion.status && completion.status !== 'SAVED' && !completion.completionId) return `Existing production row.${rowReference} Status: ${completion.status}. ERP completion ID: unverified. Same JC, operation, quantity, production date and shift are blocked.${note}`;
  if (completion.duplicateShiftUnverified || completion.duplicateDateUnverified) return `Warning: ERP completion ID: ${reference}, on ${date} by ${user};${rowReference} ${completion.duplicateShiftUnverified ? 'shift' : 'production date'} unverified. Verify ERP history before saving ${localShift(candidate)} shift.${note}`;
  return `Already entered on ${date} by ${user}. Completion ID: ${reference}.${rowReference} Shift: ${shift}. Same JC, operation, quantity, production date and shift cannot be saved again.${note}`;
}
