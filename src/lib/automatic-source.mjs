import { sourceOperationMissing } from './source-operation.mjs';
import { sourceWarnings } from './source-warnings.mjs';
import { productionDateNeedsConfirmation } from './production-date.mjs';
import { nonProductionRowReason } from './production-row-filter.mjs';

// Report all source holds separately. Completeness and confidence are different
// facts; a complete supplied JSON document can still contain uncertain rows.
export function automaticSourceIssues(row) {
  if (row.attemptId || ['SENDING', 'VERIFICATION_REQUIRED'].includes(row.status)) return [{ code: 'needs_verification', reason: 'An ERP write was attempted; verify its outcome before any resend.', action: 'Verify the existing ERP attempt.' }];
  if (row.status !== 'PENDING_REVIEW') return [{ code: 'source_review_required', reason: 'Only pending documents can be matched automatically.', action: 'Review the current document status.' }];
  const issues = [];
  const add = (code, reason, action) => issues.push({ code, reason, action });
  if (nonProductionRowReason(row)) add('non_production_note', 'This source line describes worker attendance or duty timing, not a production entry.', 'Check the PDF and reject this personnel note; do not save it as production.');
  if (row.liveReReviewAt || row.trialCompletionId) add('trial_review_required', 'Historical trial documents require individual live review.', 'Review this historical trial document for live ERP.');
  if (row.documentComplete === false) add('extraction_incomplete', 'Source extraction is marked incomplete; existing rows are preserved.', 'Open Documents and check the named source and its page coverage. Resume unfinished OCR pages when available; supplied JSON requires source verification.');
  const confidence = Number(row.extractionConfidence);
  if (row.extractionConfidence == null || row.extractionConfidence === '' || !Number.isFinite(confidence)) add('ocr_confidence_missing', 'Source confidence is unavailable; automatic approval requires at least 90%.', 'Verify the source row in Review row; do not infer a confidence score.');
  else if (confidence < 90 || confidence > 100) add('ocr_confidence_low', `Source confidence is ${confidence}%; automatic approval requires 90–100%.`, 'Check this row against the source PDF in Review row.');
  if (!Number.isSafeInteger(Number(row.jobNumber)) || Number(row.jobNumber) <= 0 || !String(row.jobName || '').trim()) add('source_identity_missing', 'Source job number and name are required for automatic matching.', 'Read the source job number/name and correct the document.');
  if (!String(row.processType || '').trim() || sourceOperationMissing(row) || row.operationAmbiguous || row.autoReadiness?.inferredOperation) add('source_operation_required', 'Source operation is missing or ambiguous.', 'Choose and confirm the correct operation against the source.');
  if (!row.sourceMachineName) add('source_machine_missing', 'Source machine name is missing.', 'Read the machine header and select its verified ERP match.');
  if (!row.workDate) add('date_missing', 'Source production date is missing.', 'Read and enter the production date from the PDF.');
  if (!Number.isFinite(Number(row.quantity)) || Number(row.quantity) <= 0) add('quantity_invalid', `Source quantity ${row.quantity == null ? 'is missing' : `“${row.quantity}” is invalid`}.`, 'Read the actual quantity from the PDF; an unreadable quantity cannot be supplied automatically.');
  if (row.dateNeedsConfirmation || (row.workDate && productionDateNeedsConfirmation(row))) add('date_confirmation_required', 'The source date requires review.', 'Check and confirm the written production date.');
  for (const reason of sourceWarnings(row)) add('source_uncertainty', reason, 'Verify the stated uncertainty against the PDF in Review row.');
  return issues;
}
