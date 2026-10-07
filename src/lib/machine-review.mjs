import { normalizeMachine } from './machine-matcher.mjs';

export function machineSelectionReview(candidate, reviewerId, reviewNote, at = new Date()) {
  return {
    sourceMachineName: candidate.sourceMachineName || '',
    actualMachineId: Number(candidate.actualMachineId),
    reviewedBy: String(reviewerId), reviewNote, at,
  };
}

export function hasConfirmedMachineSelection(source) {
  const confirmation = source.machineSelectionReview;
  return Boolean(source.reviewed && confirmation?.reviewedBy && confirmation.at
    && String(confirmation.reviewNote || '').trim().length >= 8
    && Number.isSafeInteger(Number(confirmation.actualMachineId)) && Number(confirmation.actualMachineId) > 0
    && Number(confirmation.actualMachineId) === Number(source.actualMachineId)
    && normalizeMachine(confirmation.sourceMachineName) === normalizeMachine(source.sourceMachineName));
}
