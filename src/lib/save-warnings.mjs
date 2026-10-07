import { createHash } from 'node:crypto';
import { sourceWarnings } from './source-warnings.mjs';
export function warningsForSave(entry, assessment, actor) {
  const warnings = [...new Set([...assessment.warnings, ...sourceWarnings(entry)])];
  const accepted = new Set([...(entry.acceptedWarnings || []), ...(entry.acceptedSaveWarnings || [])]);
  const fresh = warnings.filter(warning => !accepted.has(warning) || warning === assessment.overQuantity?.reason);
  const row = assessment.canonical;
  const token = createHash('sha256').update(JSON.stringify({ actor, warnings, overQuantity: assessment.overQuantity || null, selection: [row.jobCardNumber, row.jobCardKey, row.selectedOperationId, row.actualMachineId, row.quantity, row.workDate, row.operator, row.remarks, row.processType, row.unit, row.jobName], updatedAt: entry.updatedAt })).digest('hex');
  return { warnings, fresh, token };
}
