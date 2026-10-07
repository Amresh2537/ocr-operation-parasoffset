import { conflictingOperationAlias } from "./confirmed-operation-policy.mjs";
import { normalizeOperation, operationGroup } from './operation-matcher.mjs';
export const ruleTypes = ['operation_alias', 'machine_alias', 'party_alias', 'job_name_to_jobcard'];

export const normalizeRuleText = value => String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase();

const knownSources = {
  'printing__1_.pdf': 'printing', 'printing (6).pdf': 'printing',
  'post_press__1_.pdf': 'post-press', 'post press (2).pdf': 'post-press',
  'binding__2_.pdf': 'binding', 'binding (4).pdf': 'binding',
};

function documentGroup(name) {
  const value = String(name || '').toLowerCase();
  if (/post[ _-]*press/.test(value)) return 'post-press';
  if (/printing/.test(value)) return 'printing';
  if (/binding/.test(value)) return 'binding';
  return '';
}

export function ruleScope(entry) {
  return { group: String(entry?.sourceGroup || knownSources[entry?.sourceDocument] || knownSources[entry?.fileName] || documentGroup(entry?.fileName) || '').trim().toLowerCase().replace('post_press', 'post-press'), party: normalizeRuleText(entry?.sourceParty || entry?.originalSource?.clientName || entry?.clientName) };
}

export function sourceForRule(entry, type) {
  if (type === 'operation_alias') return entry.sourceOperationMissing || entry.operationExplicit === false ? '[operation missing on page]' : entry.originalSource?.processType ?? entry.processType;
  if (type === 'machine_alias') return entry.originalSource?.sourceMachineName ?? entry.sourceMachineName;
  if (type === 'party_alias') return entry.originalSource?.clientName || entry.clientName;
  if (type === 'job_name_to_jobcard') return entry.originalSource?.jobName || entry.jobName;
  return '';
}

export function ruleKey({ type, group, party, pdf_text }) {
  return [type, group, party, normalizeRuleText(pdf_text)].join('|');
}

export function appliesTo(rule, entry) {
  const scope = ruleScope(entry);
  return rule?.active === true && !(rule.type === 'operation_alias' && conflictingOperationAlias(rule.pdf_text, rule.erp_target)) && rule.group === scope.group && rule.party === scope.party
    && Boolean(scope.group && scope.party)
    && normalizeRuleText(rule.pdf_text) === normalizeRuleText(sourceForRule(entry, rule.type));
}

export function suggestLearnedRules(entry, rules) {
  const matches = (rules || []).filter(rule => appliesTo(rule, entry));
  const suggestions = {};
  for (const rule of matches) {
    if (rule.type === 'operation_alias') suggestions.operationName = rule.erp_target;
    if (rule.type === 'machine_alias') suggestions.machineId = rule.erp_target;
    if (rule.type === 'party_alias') suggestions.partyName = rule.erp_target;
    if (rule.type === 'job_name_to_jobcard') suggestions.jobCardNumber = rule.erp_target;
  }
  return { suggestions, applied: matches.map(rule => ({ id: String(rule._id || rule.id), type: rule.type, group: rule.group, party: rule.party, active: rule.active, pdf_text: rule.pdf_text, erp_target: rule.erp_target, status: rule.status })) };
}

export function ruleConfirmation(previous, target, rowId) {
  const sameTarget = normalizeRuleText(previous?.erp_target) === normalizeRuleText(target);
  const rows = sameTarget ? [...new Set(previous?.confirmationRows || [])] : [];
  if (!rows.includes(rowId)) rows.push(rowId);
  return { erp_target: String(target), confirmationRows: rows, confirmationCount: rows.length, status: rows.length >= 3 ? 'trusted' : 'suggested', active: true };
}

export function withLearnedSuggestions(entry, rules) {
  // Recompute at read time: edited, disabled or deleted rules cannot leave stale suggestions.
  const result = suggestLearnedRules(entry, rules);
  return { ...entry, learnedRuleSuggestions: result.suggestions, appliedRules: result.applied };
}

export function scopedMatchingSkills(entry, rules, skills = {}) {
  const matches = (rules || []).filter(rule => appliesTo(rule, entry));
  return { ...skills,
    learnedOperationAliases: matches.filter(rule => rule.type === 'operation_alias').map(rule => ({
      group: operationGroup({ processType: sourceForRule(entry, rule.type) }) || rule.group,
      sourceKey: normalizeOperation(rule.pdf_text), erpName: rule.erp_target,
    })),
    learnedMachineAliases: matches.filter(rule => rule.type === 'machine_alias').map(rule => ({ sourceName: rule.pdf_text, machineId: Number(rule.erp_target) })),
  };
}
