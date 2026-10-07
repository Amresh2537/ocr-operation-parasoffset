import { groupConfirmationValid, groupReviewSnapshot } from './group-review.mjs';
import { candidateMatch } from './job-card-match.mjs';
import { partyWarning } from './production-reference.mjs';
export function jobNumberMatch(source, card) {
  const number = Number(source.jobNumber);
  if (!Number.isSafeInteger(number) || number <= 0) return false;
  return [card?.jobNumber, card?.jobCardNumber ?? source.jobCardNumber].some(value => Number(value) === number);
}
export function jobNumberReviewConfirmed(source, card) {
  const evidence = source.jobNumberMatchReview;
  return Boolean(source.reviewed && evidence?.confirmedBy && evidence.confirmedAt
    && Number(evidence.sourceJobNumber) === Number(source.jobNumber)
    && Number(evidence.jobCardNumber) === Number(card?.jobCardNumber ?? source.jobCardNumber)
    && (!card?.cardKey || evidence.jobCardKey === card.cardKey)
    && (!source.jobCardKey || evidence.jobCardKey === source.jobCardKey));
}
export function jobNumberReviewBlock(source, card) {
  if ((source.jobNumberMatchRequired || jobNumberMatch(source, card)) && !jobNumberReviewConfirmed(source, card)) return {
    reasonCode: 'job_number_match_confirmation_required',
    reason: `PDF Job No. ${source.jobNumber} matches ERP. Explicitly confirm this number match in individual review before saving.`,
  };
  return null;
}

export function jobIdentityConflict(source, card) {
  if (!card || !jobNumberMatch(source, card)) return null;
  const nameConflict = candidateMatch({ ...card, names: card.names || [card.jobName || ''], references: card.references || [] }, source).nameConflict;
  const partyConflict = Boolean(partyWarning(source.clientName, card.clientName));
  return nameConflict || partyConflict ? { sourceJobNumber: Number(source.jobNumber), jobCardNumber: Number(card.jobCardNumber), jobCardKey: card.cardKey, sourceName: source.jobName || '', sourceParty: source.clientName || '', erpName: card.jobName || '', erpParty: card.clientName || '' } : null;
}
export function identityResolutionBlock(source, card) {
  const conflict = card ? jobIdentityConflict(source, card) : source.jobIdentityConflict;
  if (!conflict) return null;
  const resolution = source.jobIdentityResolution;
  const snapshotValid = !resolution?.snapshot || (resolution.snapshot === groupReviewSnapshot(source) && groupConfirmationValid(source));
  if ((source.reviewed || (resolution?.snapshot && snapshotValid)) && snapshotValid && resolution?.resolvedBy && resolution.resolvedAt && String(resolution.note || '').trim().length >= 3 && JSON.stringify(resolution.conflict) === JSON.stringify(conflict)) return null;
  return { reasonCode: 'job_identity_needs_resolution', reason: 'Needs resolution: PDF Job No. matches ERP JC but job name/party conflicts. Enter a short resolution note after checking the source.' };
}
