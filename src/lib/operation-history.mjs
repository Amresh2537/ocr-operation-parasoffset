import { conflictingOperationAlias } from "./confirmed-operation-policy.mjs";
import { normalizeRuleText, ruleScope } from './learned-rules.mjs';
export function operationSequenceKey(entry) {
  const explicit = entry.operationSequence || entry.sequenceKey || entry.originalSource?.operationSequence;
  if (explicit) return `sequence:${normalizeRuleText(explicit)}|machine:${normalizeRuleText(entry.originalSource?.sourceMachineName || entry.sourceMachineName)}|pattern:${operationPagePattern(entry)}`;
  const machine = entry.originalSource?.sourceMachineName || entry.sourceMachineName;
  // Physical machine/stage plus section is the conservative fallback sequence context.
  return machine ? `machine:${normalizeRuleText(machine)}|pattern:${operationPagePattern(entry)}` : '';
}
export function inferOperationFromHistory(source, rows) {
  const scope = ruleScope(source), sequence = operationSequenceKey(source);
  if (!sequence || !scope.group || !scope.party) return null;
  const matches = (rows || []).filter(row => row.reviewed && ['MATCHED', 'SAVED'].includes(row.status)
    && String(row._id || row.id) !== String(source._id || source.id)
    && ruleScope(row).group === scope.group && ruleScope(row).party === scope.party
    && !(String(row.fileId || row.fileName) === String(source.fileId || source.fileName) && row.workDate === source.workDate)
    && operationSequenceKey(row) === sequence && row.operationName
    && (!row.sourceOperationMissing || row.operationConfirmedByReviewer));
  const names = new Set(matches.map(row => normalizeRuleText(row.operationName)));
  const runs = new Set(matches.map(row => String(row.fileId || row.fileName) + '|' + row.workDate));
  if (names.size !== 1 || runs.size < 3) return null;
  return { name: matches[0].operationName, sequence, confirmations: runs.size, reliable: true, note: 'Operation missing on PDF; suggested from at least 3 consistent prior runs of the same group/page pattern/machine. Reviewer confirmation required.' };
}

export function operationPagePattern(entry) {
 return normalizeRuleText(entry.pagePattern || entry.originalSource?.pagePattern || entry.sectionLabel || (entry.page ? `register-page-${entry.page}` : ''));
}
export function inferOperationFromRules(source, rules) {
 const scope=ruleScope(source),pattern=operationPagePattern(source),machine=normalizeRuleText(source.originalSource?.sourceMachineName || source.sourceMachineName);
 if(!pattern || !machine)return null;
 const matches=(rules || []).filter(rule=>rule.active && !conflictingOperationAlias(rule.pdf_text,rule.erp_target) && rule.type==='operation_alias' && rule.group===scope.group && rule.party===scope.party && rule.pagePattern===pattern && rule.sourceMachine===machine && rule.confirmationCount>=1);
 if(new Set(matches.map(r=>normalizeRuleText(r.erp_target))).size!==1)return null;
 return {name:matches[0].erp_target,reliable:false,note:'Operation missing on PDF; scoped learned page/machine suggestion only. Confirm each row.'};
}
