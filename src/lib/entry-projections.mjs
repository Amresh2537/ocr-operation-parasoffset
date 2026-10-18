import { completionProjection } from './completed-work.mjs';

// Historical readiness records contain entire ERP search inventories (up to
// ~1 MB per row). Review loads its candidates from the authenticated search
// endpoint; these inventories are not used for approvals or save protection.
export const productionEntryProjection = { 'autoReadiness.candidates': 0 };

// Listing/report views need history labels, remarks and dates, but not repeated
// historical validation snapshots or private save caches/payloads. Review/save
// endpoints keep productionEntryProjection and read their full approval evidence.
export const workspaceEntryProjection = {
  ...productionEntryProjection,
  savePrevalidation: 0, payload: 0,
  'resolutionHistory.snapshot': 0, 'resolutionHistory.confirmedValues': 0,
};

export function readinessCandidateSummaries(cards) {
  // Keep a bounded diagnostic shortlist, including exact-number alternatives.
  // Names/descriptions and nested ERP inventories remain in live search results.
  const shortlist = [...new Map([...cards.slice(0, 10), ...cards.filter(card => card.idMatch)]
    .map(card => [card.cardKey, card])).values()];
  const fields = ['cardKey', 'jobCardNumber', 'financialYear', 'score', 'idMatch', 'nameConflict', 'closed', 'operationAvailable'];
  return shortlist.map(card => Object.fromEntries(fields.map(field => [field, card[field]])));
}

// Queue ticks only reconcile state and completion evidence, not review context.
// Include the whole saveQueue instead of its nested status to avoid Mongo's
// parent/child projection collision.
export const saveQueueEntryProjection = {
  ...Object.fromEntries(Object.entries(completionProjection).filter(([key]) => key !== 'saveQueue.status')),
  ...Object.fromEntries(['saveQueue', 'overQuantity', 'duplicateBlockedReason', 'error'].map(key => [key, 1])),
};
