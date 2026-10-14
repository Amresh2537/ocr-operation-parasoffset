import { productionEntryProjection } from "./entry-projections.mjs";
import "server-only";
import { conflictingOperationAlias } from "./confirmed-operation-policy.mjs";
import { inferOperationFromHistory, inferOperationFromRules, operationPagePattern } from './operation-history.mjs';
import { sourceOperationMissing } from './source-operation.mjs';
import { database } from './mongodb';
import { normalizeRuleText, ruleKey, ruleScope, sourceForRule, ruleConfirmation, suggestLearnedRules, scopedMatchingSkills } from './learned-rules.mjs';

export async function scopedRules(db, entry) {
  const { group, party } = ruleScope(entry);
  if (!group || !party) return [];
  return db.collection('learned_rules').find({ group, party, active: true }).limit(200).toArray();
}

export async function applyStoredRules(db, entry) {
  return suggestLearnedRules(entry, await scopedRules(db, entry));
}

export async function confirmLearnedRule(db, { entry, type, target, rowId, actor }) {
  const { group, party } = ruleScope(entry);
  const pdf_text = String(sourceForRule(entry, type) || '').trim();
  if (type === 'operation_alias' && conflictingOperationAlias(pdf_text, target)) return null;
  if (!group || !party || !pdf_text || !String(target || '').trim()) return null;
  const _id = ruleKey({ type, group, party, pdf_text });
  const collection = db.collection('learned_rules');
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const previous = await collection.findOne({ _id });
    if (previous && !previous.active) return null;
    const now = new Date();
    const next = ruleConfirmation(previous, target, rowId);
    const filter = previous ? { _id, active: true, revision: previous.revision ?? { $exists: false } } : { _id };
    try {
      const result = await collection.updateOne(filter, { $set: {
        type, group, party, pdf_text, ...next, ...(type === 'operation_alias' ? { pagePattern: operationPagePattern(entry), sourceMachine: normalizeRuleText(entry.originalSource?.sourceMachineName || entry.sourceMachineName) } : {}), revision: (previous?.revision || 0) + 1, lastConfirmedBy: actor, lastConfirmedAt: now,
        sourceFile: entry.fileName || '', updatedAt: now,
      }, $setOnInsert: { createdAt: now } }, { upsert: !previous });
      if (result.matchedCount || result.upsertedCount) return next;
    } catch (error) { if (error.code !== 11000) throw error; }
  }
  throw new Error('Rule changed concurrently; confirmation was not recorded.');
}

export async function confirmReviewerCorrections({ entry, candidate, selectedCard, session, rowId }) {
  const db = await database();
  const actor = String(session.user.userId);
  const proposals = [
    ['operation_alias', candidate.operationName],
    ['machine_alias', candidate.actualMachineId],
    ['party_alias', selectedCard?.clientName],
    ['job_name_to_jobcard', candidate.jobCardNumber],
  ];
  await Promise.all(proposals.map(([type, target]) => confirmLearnedRule(db, { entry, type, target, rowId, actor }))); 
}

export async function matchingSkills(entry, skills) {
  const db = await database();
  // History is only needed to suggest a missing operation. Once the reviewer
  // explicitly selects it, loading 200 historical rows cannot improve that
  // decision and delays every review/save on a slow database connection.
  const needsOperationSuggestion = sourceOperationMissing(entry) && !entry.operationConfirmedByReviewer;
  const [rules, history] = await Promise.all([
    scopedRules(db, entry),
    needsOperationSuggestion ? db.collection('entries').find({ reviewed: true, status: { $in: ['MATCHED', 'SAVED'] } }, { projection: productionEntryProjection }).limit(200).toArray() : [],
  ]);
  return { ...scopedMatchingSkills(entry, rules, skills), inferredOperation: needsOperationSuggestion ? inferOperationFromHistory(entry, history) || inferOperationFromRules(entry, rules) : null };
}
