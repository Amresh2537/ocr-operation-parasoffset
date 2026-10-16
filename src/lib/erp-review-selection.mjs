// Review selection is kept on the draft; ERP options never approve it.
export function suggestedReviewCardNumber(draft) {
  if (draft.jobCardSelectionConfirmed) return '';
  if (Number(draft.jobCardNumber) > 0) return String(draft.jobCardNumber);
  const previous = Number(draft.previousJobCardNumber);
  // Keep a group's name-based recommendation visible while the fresh search
  // runs, without reviving a conflicting historical mapping for a written job.
  return previous > 0 && (!(Number(draft.jobNumber) > 0) || Number(draft.jobNumber) === previous) ? String(previous) : '';
}

export function selectReviewCard(draft, card, explicit = true) {
  return { ...draft, jobCardNumber: card ? String(card.jobCardNumber) : '', jobCardKey: card?.cardKey || '',
    jobCardSelectionConfirmed: Boolean(card && explicit), selectedOperationId: '', actualMachineId: '',
    operationSelectionManual: false, operationConfirmedByReviewer: false, jobNumberMatchConfirmed: false,
    operationName: '', actualMachineName: '', conflictResolutionNote: '' };
}
export function reviewSelectionIssue(row, { requireExplicit = false, card, operations, machines } = {}) {
  if (!(Number(row.jobCardNumber) > 0) || (requireExplicit && row.jobCardSelectionConfirmed !== true)
    || (card && (Number(card.jobCardNumber) !== Number(row.jobCardNumber) || (row.jobCardKey && card.cardKey !== row.jobCardKey))))
    return { code: 'job_card_missing', reason: 'Select an ERP Job Card after checking the source.' };
  if (!(Number(row.selectedOperationId) > 0) || (operations && !operations.some(item => Number(item.operationId) === Number(row.selectedOperationId))))
    return { code: 'operation_missing', reason: 'Select ERP operation.' };
  if (!(Number(row.actualMachineId) > 0) || (machines && !machines.some(item => Number(item.id) === Number(row.actualMachineId))))
    return { code: 'machine_missing', reason: 'Select machine.' };
  return null;
}
