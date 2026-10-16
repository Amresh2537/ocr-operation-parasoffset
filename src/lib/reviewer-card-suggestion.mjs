import { hasJobNumber, matchesJobNumber } from './job-card-match.mjs';

export function reviewerCardSuggestion(body, source = {}) {
  const cards = (body.cards || []).filter(card => card.cardKey && !card.closed && !card.nameConflict
    && (!hasJobNumber(source) || matchesJobNumber(card, source)));
  // Planned-operation confidence is separate from card identity. Prefilling a
  // card loads its actual operations; it does not approve an operation or save.
  // Keep a selection the reviewer has already made. Otherwise prefill the
  // highest percentage, even when the next candidate has a similar score.
  const existing = source.jobCardSelectionConfirmed && cards.find(card => card.cardKey === source.jobCardKey);
  if (existing) return existing;
  const score = card => card.score != null && Number.isFinite(Number(card.score)) ? Number(card.score)
    : card.cardKey === body.suggestedJobCardKey ? (Number(body.jobNameMatchScore) || 0) / 100 : 0;
  return [...cards].sort((left, right) => score(right) - score(left))[0] || null;
}
