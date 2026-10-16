import { uniqueJobCards, normalizeJobText, candidateMatch, plannedOperation } from './job-card-match.mjs';

// Manual lookup follows the typed query. PDF evidence is used only to label
// conflicts; it must not filter out a card the reviewer explicitly searched for.
export async function searchErpJobCards(query, source, request) {
  const search = String(query || '').trim();
  const normalized = normalizeJobText(search);
  if (!normalized) return { cards: [], total: 0 };
  const number = /^(?:jc\s*)?(\d+)$/.exec(normalized)?.[1]?.replace(/^0+(?=\d)/, '');
  const matches = card => number
    ? String(card.jobCardNumber).includes(number)
    : normalized.split(' ').every(term => normalizeJobText([
      card.jobName, card.clientName, ...card.references,
    ].join(' ')).includes(term));
  const read = async path => {
    const result = await request(path);
    if (result.code !== 200 || !Array.isArray(result.body)) throw new Error(`ERP Job Card search failed (HTTP ${result.code}). Try again.`);
    return result.body;
  };
  let cards = uniqueJobCards(await read(`/api/job-cards?${new URLSearchParams({ search })}`)).filter(matches);
  if (!cards.length) cards = uniqueJobCards(await read('/api/job-cards')).filter(matches);
  cards = cards.map(card => ({ ...card, ...candidateMatch(card, source), operationAvailable: plannedOperation(card, source) }));
  cards.sort((a, b) => Number(String(b.jobCardNumber) === number) - Number(String(a.jobCardNumber) === number)
    || Number(a.closed) - Number(b.closed) || b.score - a.score
    || b.financialYear.localeCompare(a.financialYear) || a.jobCardNumber - b.jobCardNumber);
  return { cards: cards.slice(0, 100), total: cards.length };
}
