import { jobNumberMatch } from "./job-number-review.mjs";
import { sourceWarnings } from "./source-warnings.mjs";
import { operationSelectionRequired } from "./source-operation.mjs";
import { productionDateNeedsConfirmation } from "./production-date.mjs";

const FIELDS = ["jobNumber", "clientName", "jobName", "jobNameSearch", "reference", "sourceMachineName", "shift", "processType", "colour", "printSpec", "workDate", "quantity", "unit", "side", "operator"];

export function bulkReviewEligibility(entry) {
  if (entry.status !== "PENDING_REVIEW" || entry.attemptId) return "Only pending rows without an ERP write attempt can be approved.";
  if (jobNumberMatch(entry, { jobCardNumber: entry.autoReadiness?.suggestedJobCardNumber || entry.jobCardNumber }) || entry.autoReadiness?.jobNumberMatchRequired) return "Job number matches ERP; resolve its confirmation flag in individual review.";
  if (entry.liveReReviewAt) return "Historical trial rows require individual reviewer approval for live ERP.";
  if (entry.appliedRules?.length) return "Learned rule suggestions require individual reviewer confirmation.";
  if (sourceWarnings(entry).length) return "JSON row uncertainties require individual reviewer confirmation.";
  if (!Number.isSafeInteger(Number(entry.jobNumber)) || Number(entry.jobNumber) <= 0) return "PDF Job No. is missing; check the source row individually.";
  if (operationSelectionRequired(entry)) return "Operation missing. Choose the operation in individual review.";
  if (entry.autoReadiness?.state !== "READY") return "Run readiness and resolve its warnings first.";
  if (Number(entry.extractionConfidence || 0) < 90) return "Extraction confidence is below 90%; review this row individually.";
  if (entry.documentComplete === false) return "PDF extraction was incomplete; review this row individually.";
  if (entry.dateNeedsConfirmation && productionDateNeedsConfirmation(entry)) return "The PDF year was normalized from uncertain handwriting; confirm the date individually.";
  if (!entry.workDate || !entry.processType || !entry.sourceMachineName || !entry.quantity) return "PDF date, operation, machine or quantity is missing.";
  if (!entry.autoReadiness.suggestedJobCardNumber || !entry.autoReadiness.suggestedOperationId || !entry.autoReadiness.suggestedMachineId) return "ERP suggestion is incomplete.";
  return null;
}

export function bulkReviewSource(entry) {
  const source = Object.fromEntries(FIELDS.map((field) => [field, entry[field] ?? null]));
  return {
    ...source,
    originalSource: entry.originalSource,
    extractedQuantity: entry.extractedQuantity,
    fileName: entry.fileName,
    page: entry.page,
    sourceRow: entry.sourceRow,
    dateSourceText: entry.dateSourceText,
    createdAt: entry.createdAt,
    rawText: entry.rawText,
    rawHeaderText: entry.rawHeaderText,
    sourceGroup: entry.sourceGroup,
    sourceParty: entry.sourceParty || entry.originalSource?.clientName || entry.clientName,
    sourceOperationMissing: entry.sourceOperationMissing,
    operationConfirmedByReviewer: entry.operationConfirmedByReviewer,
    dateNeedsConfirmation: entry.dateNeedsConfirmation,
    shiftConfirmedByReviewer: entry.shiftConfirmedByReviewer,
    jobCardKey: entry.autoReadiness.suggestedJobCardKey || undefined,
    jobCardNumber: Number(entry.autoReadiness.suggestedJobCardNumber),
    selectedOperationId: Number(entry.autoReadiness.suggestedOperationId),
    actualMachineId: Number(entry.autoReadiness.suggestedMachineId),
    remarks: entry.remarks || `File ${entry.fileName} page ${entry.page} row ${entry.sourceRow} | PDF and ERP mapping verified in bulk review`,
  };
}
