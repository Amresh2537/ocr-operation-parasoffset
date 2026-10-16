import { candidateMatch, hasJobNumber, matchesJobNumber } from './job-card-match.mjs';
import { rankOperationCandidates } from './operation-matcher.mjs';
import { rankMachineCandidates, normalizeMachine } from './machine-matcher.mjs';
import { eligibleMachines } from './production-policy.mjs';
import { appliesTo, scopedMatchingSkills, normalizeRuleText } from './learned-rules.mjs';
export const groupAiDefaults = { enabled: true, threshold: 95, dailyLimit: 20, cacheHours: 24 };
export function normalizeGroupAiConfig(stored = {}) {
  const valid = (field, min, max) => Number.isInteger(stored[field]) && stored[field] >= min && stored[field] <= max ? stored[field] : groupAiDefaults[field];
  return { enabled: stored.enabled === undefined ? groupAiDefaults.enabled : stored.enabled === true, threshold: valid('threshold', 50, 100), dailyLimit: valid('dailyLimit', 0, 1000), cacheHours: valid('cacheHours', 1, 168) };
}
export function groupAiStops(rows) {
  const stops = new Set();
  for (const row of rows) {
    if (!(Number.isSafeInteger(Number(row.jobNumber)) && Number(row.jobNumber) > 0)) stops.add('Job No missing — reviewer confirmation required');
    if (!String(row.jobName || '').trim() && !Number(row.jobNumber)) stops.add('Job identity missing');
    if (!(Number(row.quantity) > 0)) stops.add('Quantity missing');
    if (row.status === 'DUPLICATE' || row.duplicateBlockedReason || row.groupReviewHolds?.some(hold => hold.code === 'duplicate')) stops.add('Duplicate blocked');
    if (row.attemptId || ['SENDING', 'VERIFICATION_REQUIRED', 'SAVED'].includes(row.status) || ['QUEUED', 'RUNNING'].includes(row.saveQueue?.status)) stops.add('Attempted or queued row is locked');
    if (row.operationAmbiguous || row.autoReadiness?.operationAmbiguous || row.autoReadiness?.state === 'needs_review') stops.add('Ambiguous mapping requires reviewer choice');
  }
  return [...stops];
}
export function validateGroupSuggestions(raw, context, config = groupAiDefaults) {
  const { rows, cards, operations, machines, parties, rules = [] } = context;
  const stops = groupAiStops(rows);
  if (rows.some(row => !row.jobCardKey && cards.filter(card => matchesJobNumber(card, row)).length > 1)) stops.push('Ambiguous JC financial year requires reviewer choice');
  const numberRows = rows.filter(hasJobNumber);
  const eligibleCard = card => numberRows.every(row => matchesJobNumber(card, row));
  if (numberRows.length && !cards.some(eligibleCard)) stops.push('PDF Job No. not found in ERP candidates — verify the source number; do not substitute a name match');
  const currentCardKey = rows[0]?.jobCardKey || rows[0]?.autoReadiness?.suggestedJobCardKey;
  const currentNumber = Number(rows[0]?.jobCardNumber || rows[0]?.autoReadiness?.suggestedJobCardNumber || rows[0]?.jobNumber);
  const currentCards = cards.filter(card => currentCardKey ? card.cardKey === currentCardKey : card.jobCardNumber === currentNumber);
  if (currentCards.length === 1) {
    const ranks = rows.map(row => rankOperationCandidates(operations.filter(op => op.cardKey === currentCards[0].cardKey), row));
    if (ranks.some(rank => rank.ambiguous)) stops.push('Ambiguous component requires reviewer choice');
    if (new Set(ranks.map(rank => rank.autoSelected?.operationId).filter(Boolean)).size > 1) stops.push('Different PDF components in this group require reviewer choice');
  }
  const trusted = rules.filter(rule => rule.status === 'trusted' && rule.confirmationCount >= 3 && new Set(rule.confirmationRows || []).size >= 3 && rows.every(row => appliesTo(rule, row)));
  raw = { ...raw };
  const distinctRule = type => { const candidates = trusted.filter(rule => rule.type === type); return new Set(candidates.map(rule => rule.erp_target)).size === 1 ? candidates[0] : null; };
  const learnedEvidence = { confidence: 100, reason: 'Trusted scoped rule confirmed on at least three distinct rows' };
  const jcRule = distinctRule('job_name_to_jobcard');
  if (!raw.jobCards?.length && jcRule) raw.jobCards = cards.filter(card => card.jobCardNumber === Number(jcRule.erp_target)).slice(0, 3).map(card => ({ cardKey: card.cardKey, ...learnedEvidence }));
  const machineRule = distinctRule('machine_alias');
  if (!raw.machine?.machineId && machineRule) raw.machine = { machineId: Number(machineRule.erp_target), sourceText: machineRule.pdf_text, ...learnedEvidence };
  const partyRule = distinctRule('party_alias');
  if (!raw.party?.partyName && partyRule) raw.party = { partyName: partyRule.erp_target, sourceText: partyRule.pdf_text, ...learnedEvidence };
  const operationRule = distinctRule('operation_alias');
  const learnedOps = operationRule ? operations.filter(op => normalizeRuleText(op.operationName) === normalizeRuleText(operationRule.erp_target)) : [];
  if (!raw.operation?.operationId && learnedOps.length === 1) raw.operation = { operationId: learnedOps[0].operationId, cardKey: learnedOps[0].cardKey, ...learnedEvidence };
  const evidence = (item, origin = 'AI') => ({ confidence: Number.isInteger(item?.confidence) && item.confidence >= 0 && item.confidence <= 100 ? item.confidence : 0, reason: String(item?.reason || 'Reviewer must check source evidence').slice(0, 300), label: origin === 'AI' ? 'AI suggested' : 'Trusted learned rule', origin });
  const output = { jobCards: [], operation: null, machine: null, party: null, rejection: null, summary: null, autoSelection: {}, hardStops: stops };
  const canAuto = (item, checked, rule) => !stops.length && checked && (Boolean(rule) || item.confidence >= config.threshold);
  const proposedCards = [...(raw.jobCards || [])].filter(item => cards.some(card => card.cardKey === item.cardKey && eligibleCard(card))).sort((left, right) => Number(right.confidence) - Number(left.confidence)).slice(0, 3);
  for (const suggestion of proposedCards) {
    const card = cards.find(card => card.cardKey === suggestion.cardKey && !card.closed);
    if (!card || output.jobCards.some(item => item.cardKey === card.cardKey)) continue;
    const rule = trusted.find(rule => rule.type === 'job_name_to_jobcard' && Number(rule.erp_target) === card.jobCardNumber);
    const item = { ...evidence(suggestion, rule ? 'learned' : 'AI'), cardKey: card.cardKey, jobCardNumber: card.jobCardNumber, name: card.jobName, clientName: card.clientName };
    const checked = rows.every(row => { const match = candidateMatch(card, row); return (!row.jobCardKey || row.jobCardKey === card.cardKey) && /open|pending|active|progress/i.test(card.status || '') && match.idMatch && !match.nameConflict && (match.score >= .7 || Boolean(rule)); });
    item.autoSelected = output.jobCards.length === 0 && canAuto(item, checked, rule) && (!proposedCards[1] || Number(suggestion.confidence) - Number(proposedCards[1].confidence) >= 10);
    if (item.autoSelected) Object.assign(output.autoSelection, { jobCardNumber: card.jobCardNumber, jobCardKey: card.cardKey });
    output.jobCards.push(item);
  }
  const selectedCard = cards.find(card => card.cardKey === (output.autoSelection.jobCardKey || rows[0]?.jobCardKey || rows[0]?.autoReadiness?.suggestedJobCardKey));
  const op = raw.operation && operations.find(op => op.operationId === Number(raw.operation.operationId) && op.cardKey === raw.operation.cardKey);
  if (op && cards.some(card => card.cardKey === op.cardKey && !card.closed && eligibleCard(card))) {
    const scoped = operations.filter(item => item.cardKey === op.cardKey && !/closed|completed|cancelled/i.test(item.status || ''));
    const rule = trusted.find(rule => rule.type === 'operation_alias' && normalizeRuleText(rule.erp_target) === normalizeRuleText(op.operationName));
    const ranks = rows.map(row => rankOperationCandidates(scoped, { ...row, ...scopedMatchingSkills(row, rule ? [rule] : []) }));
    const checked = selectedCard?.cardKey === op.cardKey && /pending|open|active|running|scheduled/i.test(op.status || '') && ranks.every(rank => !rank.ambiguous && Number(rank.autoSelected?.operationId) === op.operationId);
    const item = { ...evidence(raw.operation, rule ? 'learned' : 'AI'), ...op, autoSelected: canAuto(evidence(raw.operation), checked, rule) };
    output.operation = item;
    if (item.autoSelected) output.autoSelection.selectedOperationId = op.operationId;
    if (ranks.some(rank => rank.ambiguous)) output.hardStops = [...new Set([...output.hardStops, 'Ambiguous component requires reviewer choice'])];
  }
  const machine = raw.machine && machines.find(machine => machine.id === Number(raw.machine.machineId));
  if (machine && rows.every(row => eligibleMachines([machine], row).length)) {
    const rule = trusted.find(rule => rule.type === 'machine_alias' && Number(rule.erp_target) === machine.id);
    const checked = rows.every(row => Number(rankMachineCandidates(machines, row.sourceMachineName, scopedMatchingSkills(row, rule ? [rule] : [])).autoSelected?.id) === machine.id);
    const item = { ...evidence(raw.machine, rule ? 'learned' : 'AI'), machineId: machine.id, name: machine.name, sourceText: String(raw.machine.sourceText || '').slice(0, 160), autoSelected: canAuto(evidence(raw.machine), checked, rule) };
    output.machine = item;
    if (item.autoSelected) output.autoSelection.actualMachineId = machine.id;
  }
  if (raw.party?.partyName && parties.includes(raw.party.partyName)) {
    const rule = trusted.find(rule => rule.type === 'party_alias' && normalizeRuleText(rule.erp_target) === normalizeRuleText(raw.party.partyName));
    const checked = (!selectedCard || selectedCard.clientName === raw.party.partyName) && rows.every(row => normalizeMachine(row.clientName) === normalizeMachine(raw.party.partyName) || Boolean(rule));
    const item = { ...evidence(raw.party, rule ? 'learned' : 'AI'), partyName: raw.party.partyName, sourceText: String(raw.party.sourceText || '').slice(0, 160), autoSelected: canAuto(evidence(raw.party), checked, rule) };
    output.party = item;
    if (item.autoSelected) output.autoSelection.clientName = item.partyName;
  }
  if (raw.rejection) output.rejection = { ...evidence(raw.rejection), explanation: String(raw.rejection.explanation || '').slice(0, 300), fix: String(raw.rejection.fix || '').slice(0, 300) };
  if (raw.summary) output.summary = { ...evidence(raw.summary), text: String(raw.summary.text || '').slice(0, 400) };
  // Component ambiguity is a hard stop even when another field independently matches.
  if (output.hardStops.length) { output.autoSelection = {}; for (const item of [...output.jobCards, output.operation, output.machine, output.party].filter(Boolean)) item.autoSelected = false; }
  return output;
}
