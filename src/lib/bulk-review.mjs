import { productionDateNeedsConfirmation } from "./production-date.mjs";

const FIELDS = ["jobNumber", "clientName", "jobName", "jobNameSearch", "reference", "sourceMachineName", "shift", "processType", "colour", "printSpec", "workDate", "quantity", "unit", "side", "operator"];

export function bulkReviewEligibility(entry) {
  if (entry.status !== "PENDING_REVIEW" || entry.attemptId) return "Only pending rows without an ERP write attempt can be approved.";
  if (entry.autoReadiness?.state !== "READY") return "Run readiness and resolve its warnings first.";
  if (Number(entry.extractionConfidence || 0) < 90) return "Extraction confidence is below 90%; review this row individually.";
  if (entry.documentComplete === false) return "PDF extraction was incomplete; review this row individually.";
  if (entry.dateNeedsConfirmation && productionDateNeedsConfirmation(entry)) return "The PDF year was normalized from uncertain handwriting; confirm the date individually.";
  if (!entry.workDate || !entry.processType || !entry.sourceMachineName || !entry.quantity) return "PDF date, operation, machine or quantity is missing.";
  if (!entry.jobNumber && !entry.jobName) return "PDF Job No. and Job Name are both missing.";
  if (!entry.autoReadiness.suggestedJobCardNumber || !entry.autoReadiness.suggestedOperationId || !entry.autoReadiness.suggestedMachineId) return "ERP suggestion is incomplete.";
  return null;
}

export function bulkReviewSource(entry) {
  const source = Object.fromEntries(FIELDS.map((field) => [field, entry[field] ?? null]));
  return {
    ...source,
    fileName: entry.fileName,
    page: entry.page,
    sourceRow: entry.sourceRow,
    dateSourceText: entry.dateSourceText,
    createdAt: entry.createdAt,
    rawText: entry.rawText,
    jobCardKey: entry.autoReadiness.suggestedJobCardKey || undefined,
    jobCardNumber: Number(entry.autoReadiness.suggestedJobCardNumber),
    selectedOperationId: Number(entry.autoReadiness.suggestedOperationId),
    actualMachineId: Number(entry.autoReadiness.suggestedMachineId),
    remarks: entry.remarks || `File ${entry.fileName} page ${entry.page} row ${entry.sourceRow} | PDF and ERP mapping verified in bulk review`,
  };
}
