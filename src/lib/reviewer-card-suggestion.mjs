export function reviewerCardSuggestion(body, source = {}) {
  const cards = body.cards || [];
  const existing = cards.find(card => source.jobCardKey && card.cardKey === source.jobCardKey);
  if (existing && !existing.closed && existing.operationAvailable !== false) return existing;
  const suggested = cards.find(card => card.cardKey === body.suggestedJobCardKey);
  if (!suggested || suggested.closed || suggested.nameConflict || suggested.operationAvailable === false) return null;
  if (body.autoSelected) return suggested;
  const confidence = Number(body.jobNameMatchScore) || 0;
  if (body.matchMethod?.startsWith('ai')) return confidence >= 75 ? suggested : null;
  const runner = cards.find(card => card.cardKey !== suggested.cardKey && !card.closed && !card.nameConflict && card.operationAvailable !== false);
  return confidence >= 60 && (!runner || (Number(suggested.score) - Number(runner.score)) >= .08) ? suggested : null;
}
