export function productionDuplicateKey(entry) {
  const values = [entry.jobCardNumber, entry.selectedOperationId || entry.operationId,
    entry.workDate, entry.quantity ?? entry.completedQty, entry.actualMachineId];
  if (values.some((value) => value === null || value === undefined || String(value).trim() === "")) return null;
  return values.map((value, index) => index === 2 ? String(value).slice(0, 10) : String(Number(value))).join("|");
}

export function findErpDuplicate(completions, candidate) {
  const candidateKey = productionDuplicateKey(candidate);
  if (!candidateKey) return null;
  return (completions || []).find((completion) => productionDuplicateKey({
    jobCardNumber: candidate.jobCardNumber,
    selectedOperationId: candidate.selectedOperationId,
    workDate: completion.workDate,
    quantity: completion.completedQty,
    actualMachineId: completion.actualMachineId,
  }) === candidateKey) || null;
}

export function duplicateMessage(completion) {
  const date = String(completion.workDate || "unknown date").slice(0, 10);
  const user = completion.createdByName || completion.createdBy || completion.recordedBy || completion.userName || completion.userId || "unknown user";
  return `Already entered on ${date} by ${user}.`;
}
