import { tokenJobScore, normalizeJobText } from './job-card-match.mjs';

export function plateMatchSource(row) {
  return { jobNumber: row.jobNumber, jobDescription: row.jobDescription, component: row.component, rawText: row.rawText, specifications: row.specifications, action: row.action };
}
export function scorePlateItems(candidate, row) {
  const component = normalizeJobText(row.component), description = normalizeJobText(row.jobDescription);
  const pocket = /\bpocket\b/.test(component), cover = /\bcover\b/.test(component);
  return candidate.items.map(item => {
    const name = normalizeJobText(item.name), base = tokenJobScore(row.jobDescription, item.name);
    let score = base;
    if (candidate.idMatch && ((pocket && /\bpocket\b/.test(name)) || (cover && /\bcover\b/.test(name)))) score = Math.max(score, .9);
    if ((pocket && !/\bpocket\b/.test(name)) || (cover && /\bpocket\b/.test(name))) score *= .45;
    // Numeric product references may distinguish nearly identical names.
    const refs = [...description.matchAll(/\b\d{2,4}\b/g)].map(match => match[0]);
    if (refs.length && refs.some(ref => new RegExp(`\\b${ref}\\b`).test(name))) score = Math.min(1, score + .08);
    return { ...item, score };
  }).sort((a, b) => b.score - a.score);
}
export function textPlateSelection(candidates) {
  const options = candidates.filter(card => !card.closed).flatMap(card => card.items.map(item => ({ card, item, score: item.score + (card.idMatch ? .15 : 0) }))).sort((a, b) => b.score - a.score);
  const best = options[0], runner = options[1];
  if (!best) return { cardKey: null, itemKey: null, autoSelected: false, confidence: 0, method: 'text', reason: 'No matching ERP item found.' };
  const autoSelected = best.card.idMatch && !best.card.nameConflict && best.item.score >= .78 && (!runner || best.score - runner.score >= .12);
  return { cardKey: best.card.cardKey, itemKey: best.item.key, autoSelected, confidence: Math.round(best.item.score * 100), method: 'text', reason: autoSelected ? 'Job number and item description/component match a distinct ERP item.' : 'Item match needs confirmation; checking AI suggestions.' };
}
export function validatedAiPlateSelection(value, candidates) {
  if (!value) return null;
  const card = candidates.find(card => card.cardKey === value.cardKey);
  const item = card?.items.find(item => item.key === value.itemKey);
  if (!card || !item || card.closed) return null;
  return { cardKey: card.cardKey, itemKey: item.key, confidence: value.confidence, reason: value.reason, method: 'ai', autoSelected: value.confidence >= 85 && card.idMatch };
}
