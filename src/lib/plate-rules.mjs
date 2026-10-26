import { z } from 'zod';
import { tokenJobScore, normalizeJobCard, candidateMatch } from './job-card-match.mjs';
import { plateDate } from './plate-erp-rules.mjs';

const text = z.string().max(2000).nullable();
const count = z.number().int().min(1).max(10000).nullable();
export const plateRowSchema = z.object({
  page: z.number().int().min(1).max(500), rawText: z.string().max(8000),
  jobNumber: text, jobDescription: text, component: text, sets: count, colours: count,
  writtenPlates: count, size: text, specifications: text, workDate: text,
  action: z.enum(['made', 'remade', 'cancelled', 'unclear']), uncertainties: z.array(z.string().max(1000)).max(30),
});
export const plateExtractionSchema = z.object({ rows: z.array(plateRowSchema).min(1).max(500) });
export const plateReviewSchema = plateRowSchema.extend({
  rowId: z.string().uuid(), cardKey: z.string().max(1000), itemKey: z.string().max(1000),
  reviewNote: z.string().max(3000), included: z.boolean(), reviewed: z.boolean().default(false),
});
export const plateReviewRequestSchema = z.object({
  version: z.number().int().min(0), approve: z.boolean(), confirmed: z.boolean().default(false), rowIds: z.array(z.string().uuid()).min(1).max(500).optional(), rows: z.array(plateReviewSchema).min(1).max(500),
});

export function plateItems(raw) {
  return [...(Array.isArray(raw.productItems) ? raw.productItems : []), ...(Array.isArray(raw.jobNames) ? raw.jobNames : [])]
    .map((item, index) => ({ key: `${index}:${String(item.id ?? item._id ?? item.itemId ?? '')}`, name: String(item.nameOfJob || item.name || item.jobName || item.description || ''), itemId: item.id ?? item._id ?? item.itemId ?? null }))
    .filter(item => item.name);
}
export function plateCandidates(rawCards, row) {
  return rawCards.map(raw => {
    const card = normalizeJobCard(raw), match = candidateMatch(card, { jobNumber: row.jobNumber, jobName: row.jobDescription });
    const items = plateItems(raw).map(item => ({ ...item, score: tokenJobScore(row.jobDescription, item.name) })).sort((a, b) => b.score - a.score);
    return { cardKey: card.cardKey, cardId: card.cardId, jobCardNumber: card.jobCardNumber, jobNumber: card.jobNumber, jobName: card.jobName, financialYear: card.financialYear, closed: card.closed, ...match, items };
  }).sort((a, b) => Number(b.idMatch) - Number(a.idMatch) || b.score - a.score);
}
export function plateValidation(row, candidate, { verifyMatch = true, confirmed = false } = {}) {
  const issues = [], conflicts = [], calculatedPlates = row.sets && row.colours ? row.sets * row.colours : null;
  const addConflict = issue => { issues.push(issue); conflicts.push(issue); };
  if (!row.jobNumber?.trim()) issues.push('Job number is missing.');
  if (!row.jobDescription?.trim()) issues.push('Job description is missing.');
  if (!row.component?.trim()) issues.push('Component is missing.');
  const cancelled = row.action === 'cancelled';
  let invalidDate = false;
  if (!cancelled) {
    try { plateDate(row.workDate); } catch (error) {
      invalidDate = true;
      issues.push(row.workDate?.trim()
        ? `${error.message} Entered register date: ${JSON.stringify(row.workDate)}.`
        : 'Register date is missing. Enter the date from the original register or select it from the calendar.');
    }
  }
  const quantityMissing = calculatedPlates === null && !(Number.isSafeInteger(row.writtenPlates) && row.writtenPlates > 0);
  if (!cancelled && quantityMissing) issues.push('Enter plate quantity, or sets and colours, for this item.');
  if (!cancelled && row.writtenPlates !== null && calculatedPlates !== null && row.writtenPlates !== calculatedPlates) addConflict(`Written plates ${row.writtenPlates} differ from sets × colours (${calculatedPlates}).`);
  if (row.action === 'unclear') issues.push('Confirm whether plates were made, remade or cancelled.');
  if (row.uncertainties?.length) issues.push(...row.uncertainties);
  if (!cancelled) {
    if (!verifyMatch) {
      if (!row.cardKey) issues.push('Select an ERP Job Card.');
      if (!row.itemKey) issues.push('Select an ERP item.');
    } else if (!candidate) issues.push('Select a verified ERP Job Card.');
    else {
      if (candidate.closed) issues.push('Selected ERP job is closed/cancelled.');
      if (!candidate.idMatch) addConflict('Register number differs from selected ERP job/card number.');
      if (candidate.nameConflict) addConflict('Register description conflicts with ERP job name.');
      const item = candidate.items.find(item => item.key === row.itemKey);
      if (!item) issues.push('Select an ERP item; the ERP must expose item details.');
      else if (tokenJobScore(row.jobDescription, item.name) < .3) addConflict('Register description conflicts with selected ERP item.');
    }
  }
  const structural = !row.jobNumber?.trim() || !row.jobDescription?.trim() || !row.component?.trim() || row.action === 'unclear'
    || (!cancelled && (invalidDate || quantityMissing || (verifyMatch ? !candidate || candidate.closed || !candidate.items.some(item => item.key === row.itemKey) : !row.cardKey || !row.itemKey)));
  const explained = confirmed || Boolean(row.reviewNote?.trim());
  const pendingIssues = issues.filter(issue => !row.uncertainties?.includes(issue) && !(explained && conflicts.includes(issue)));
  if (row.uncertainties?.length && !row.reviewed && !explained) pendingIssues.push('Verify the original photo, then tick “Reviewed this point against the original photo” or explain the uncertainty in a review note.', ...row.uncertainties);
  return { calculatedPlates, issues, pendingIssues, conflicts, structural, canApprove: !structural && (!conflicts.length || explained) && (!row.uncertainties?.length || row.reviewed || explained) };
}
// Check editable fields first; approval must still verify the identities against fresh ERP data.
export function plateApprovalIssues(rows, options = {}) {
  return rows.flatMap((row, index) => {
    const validation = row.included ? plateValidation(row, null, { ...options, verifyMatch: false }) : { canApprove: options.confirmed || Boolean(row.reviewNote?.trim()), issues: ['Add a reason for excluding this point.'] };
    return validation.canApprove ? [] : [{ rowId: row.rowId, point: index + 1, component: row.component, issues: validation.pendingIssues || validation.issues }];
  });
}
