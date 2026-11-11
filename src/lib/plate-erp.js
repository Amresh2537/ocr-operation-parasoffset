import "server-only";
import { erpRequest } from './erp';
import { plateCandidates } from './plate-rules.mjs';
import { exactPlateItems } from './plate-erp-rules.mjs';

export async function exactPlateCandidates(rawCards, row, request = erpRequest) {
  const candidates = plateCandidates(rawCards, row);
  await Promise.all(candidates.map(async candidate => {
    const id = Number(candidate.cardId);
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error('ERP candidate has no internal Job Card ID.');
    const result = await request('GET', `/api/job-cards/${id}/job-names`);
    if (result.code !== 200) throw new Error(`ERP exact job-name lookup failed (HTTP ${result.code}).`);
    candidate.items = exactPlateItems(result.body, id, row);
    candidate.idMatch ||= candidate.items.some(item => item.jobNumber === String(row.jobNumber));
  }));
  return candidates;
}
export async function verifyPlateSelection(row, approvedCandidate, request = erpRequest) {
  const result = await request('GET', `/api/job-cards?search=${encodeURIComponent(approvedCandidate.jobCardNumber)}`);
  if (result.code !== 200 || !Array.isArray(result.body)) throw new Error('ERP Job Card could not be verified.');
  let raw = result.body.filter(card => String(card.id) === String(approvedCandidate.cardId));
  if (!raw.length) {
    const catalogue = await request('GET', '/api/job-cards');
    if (catalogue.code !== 200 || !Array.isArray(catalogue.body)) throw new Error('ERP Job Card could not be verified.');
    raw = catalogue.body.filter(card => String(card.id) === String(approvedCandidate.cardId));
  }
  if (raw.length !== 1) throw new Error('Approved ERP Job Card could not be uniquely verified.');
  const candidates = await exactPlateCandidates(raw, row, request);
  const selected = candidates.find(card => card.cardKey === row.cardKey);
  if (!selected || selected.closed) throw new Error('Approved ERP Job Card changed, is closed, or no longer exists.');
  if (!selected.items.some(item => item.key === row.itemKey)) throw new Error('Approved exact ERP item changed or no longer exists.');
  return selected;
}
