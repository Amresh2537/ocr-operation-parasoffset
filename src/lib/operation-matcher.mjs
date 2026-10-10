import { rankOperationItems } from "./operation-item-match.mjs";
import { confirmedUvTarget, safeOperationAliasLines } from "./confirmed-operation-policy.mjs";
import { isManualLamination, laminationSource, isLamination } from "./production-policy.mjs";
import { operationAliases } from "../config/operation-aliases.mjs";

export function normalizeOperation(value) {
  return String(value || "").normalize("NFKC").toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\s+/g, " ").trim();
}

export function operationGroup({ processType } = {}) {
  const term = normalizeOperation(processType);
  for (const [group, families] of Object.entries(operationAliases)) {
    if (Object.entries(families).some(([canonical, names]) =>
      [canonical, ...names].some((name) => normalizeOperation(name) === term))) return group;
  }
  return null;
}

function canonicalTerm(term, group, workspaceAliases = "") {
  const key = normalizeOperation(term);
  if (!key) return "";
  for (const line of safeOperationAliasLines(workspaceAliases).split(/\r?\n/)) {
    const pair = line.split(/\s*(?:=>|=)\s*/).map(normalizeOperation);
    if (pair.length === 2 && pair.includes(key)) return pair.slice().sort().join("=");
  }
  const groups = group ? [group] : Object.keys(operationAliases);
  for (const name of groups) {
    for (const [canonical, aliases] of Object.entries(operationAliases[name] || {})) {
      if ([canonical, ...aliases].some((item) => normalizeOperation(item) === key)) return `${name}:${normalizeOperation(canonical)}`;
    }
  }
  return key;
}

function editScore(left, right) {
  if (!left || !right) return 0;
  if (left === right) return 1;
  const a = [...left];
  const b = [...right];
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let row = 1; row <= a.length; row += 1) {
    const current = [row];
    for (let column = 1; column <= b.length; column += 1) {
      current[column] = Math.min(current[column - 1] + 1, previous[column] + 1,
        previous[column - 1] + Number(a[row - 1] !== b[column - 1]));
    }
    previous = current;
  }
  return Math.max(0, 1 - previous[b.length] / Math.max(a.length, b.length));
}

function lexicalScore(left, right) {
  const leftTokens = new Set(left.split(" ").filter(Boolean));
  const rightTokens = new Set(right.split(" ").filter(Boolean));
  const shared = [...leftTokens].filter((token) => rightTokens.has(token)).length;
  const tokenScore = leftTokens.size + rightTokens.size ? 2 * shared / (leftTokens.size + rightTokens.size) : 0;
  return Math.min(0.94, editScore(left, right) * 0.8 + tokenScore * 0.2);
}

export function rankOperationCandidates(operations, source = {}) {
  const dieMachine = !laminationSource(source) && (Number(source.machineId || source.actualMachineId) === 11
    || /\bbobst\s*102\b/i.test(String(source.sourceMachineName || "")));
  const inferredProcess = dieMachine && (!source.processType || normalizeOperation(source.processType) === "bobst") ? "DIE CUTTING" : "";
  const pdfTerm = (laminationSource(source) ? 'AUTO LAMINATION' : '') || inferredProcess || source.processType || source.fallbackProcess || "";
  const normalizedPdf = normalizeOperation(pdfTerm);
  const learnedGroups = [...new Set((source.learnedOperationAliases || []).filter(item => item.sourceKey === normalizedPdf).map(item => item.group))];
  const group = source.group || operationGroup({ processType: pdfTerm }) || (learnedGroups.length === 1 ? learnedGroups[0] : null);
  const pdfCanonical = canonicalTerm(pdfTerm, group, laminationSource(source) ? '' : source.operationAliases);
  const learned = (source.learnedOperationAliases || []).find((item) =>
    item.group === group && item.sourceKey === normalizedPdf);
  const allowed = (operations || []).filter(operation => (!source.jobCardNumber || !operation.jobCardNumber || Number(source.jobCardNumber) === Number(operation.jobCardNumber)) && !isManualLamination(operation.operationName) && !isManualLamination(operation.machineName));
  const uvTarget = confirmedUvTarget(pdfTerm);
  const policyAllowed = uvTarget ? allowed.filter(operation => String(operation.operationName).trim().toUpperCase() === uvTarget) : laminationSource(source) ? allowed.filter(operation => isLamination(operation.operationName)) : allowed;
  const eligible = dieMachine && (!source.processType || normalizeOperation(source.processType) === "bobst" || pdfCanonical === "post_press:die cutting") ? allowed.filter((operation) => canonicalTerm(operation.operationName, "post_press") === "post_press:die cutting") : policyAllowed;
  const ranked = eligible.map((operation) => {
    const erpTerm = operation.operationName || "";
    const normalizedErp = normalizeOperation(erpTerm);
    const erpCanonical = canonicalTerm(erpTerm, group, laminationSource(source) ? '' : source.operationAliases);
    let score = normalizedPdf && normalizedPdf === normalizedErp ? 1 : 0;
    let reason = score ? "Exact normalized name" : "Text similarity";
    if (pdfCanonical && pdfCanonical === erpCanonical) { score = 0.98; reason = "Configured process alias"; }
    if (!laminationSource(source) && normalizedPdf && learned && normalizeOperation(learned.erpName) === normalizedErp) {
      score = 1; reason = "Saved reviewer correction";
    }
    if (!score) score = normalizedPdf ? lexicalScore(normalizedPdf, normalizedErp) : 0;
    const processScore = score;
    const machine = normalizeOperation(source.sourceMachineName);
    const targetMachine = normalizeOperation(operation.machineName);
    const machineBonus = machine && targetMachine && (machine === targetMachine || machine.includes(targetMachine) || targetMachine.includes(machine)) ? 0.025 : 0;
    const reference = normalizeOperation(source.reference);
    const target = normalizeOperation(`${operation.jobName || ""} ${operation.component || ""}`);
    const referenceBonus = reference && reference.split(" ").some((token) => token.length >= 4 && target.includes(token)) ? 0.025 : 0;
    return { operation, processScore, score: Math.min(1, score + machineBonus + referenceBonus), reason };
  }).sort((a, b) => b.score - a.score || Number(a.operation.operationId || 0) - Number(b.operation.operationId || 0));
  const sameType = ranked.filter(item => item.processScore >= .9);
  const itemMatchRequired = sameType.length > 1;
  const itemMatch = itemMatchRequired ? rankOperationItems(sameType.map(item => item.operation), source) : null;
  if (itemMatch) {
    sameType.forEach((item,index) => { item.itemScore = itemMatch.scores[index]; });
    ranked.sort((a,b) => Number(b.processScore >= .9) - Number(a.processScore >= .9) || (b.itemScore || 0) - (a.itemScore || 0) || b.score - a.score);
  }
  const best = ranked[0];
  const second = ranked[1];
  const confidence = !best || best.score < 0.55 ? "low" : best.score < 0.9 ? "medium" : "high";
  const unique = itemMatchRequired ? itemMatch.clear : !second || best.score - second.score >= 0.08;
  return {
    itemMatchRequired, itemMatchReason: itemMatch?.reason || "",
    group, pdfTerm, confidence, score: best?.score || 0,
    autoSelected: confidence === "high" && unique ? best.operation : null,
    suggestions: ranked.filter((item) => item.score > 0).slice(0, 3),
    matchedOperations: ranked.filter((item) => item.score >= .9).map(item => item.operation),
    ambiguous: Boolean(best && !unique),
  };
}

export function operationMismatchMessage(source, operations, selected, result = rankOperationCandidates(operations, source)) {
  const options = (operations || []).map((item) => item.operationName || "unnamed").join(", ") || "none";
  const selectedName = selected?.operationName || "none";
  const why = result.itemMatchRequired ? `${result.itemMatchReason}; selected component “${selected?.component || selected?.jobName || "unverified"}” (#${selected?.operationId || "?"}); first suggestion “${result.suggestions[0]?.operation.component || result.suggestions[0]?.operation.jobName || "unverified"}”` : !result.pdfTerm ? "PDF process is missing" : result.ambiguous ? "multiple options are similarly ranked" : `selected option “${selectedName}” has low similarity`;
  return `PDF process “${result.pdfTerm || "missing"}” could not be matched confidently. ERP options: ${options}. Reason: ${why}. Check the source page and choose the correct operation.`;
}

// Suggestions only: a missing source operation still needs reviewer confirmation.
// The machine must come from a confident PDF-header match, not ERP defaults.
export function suggestMissingSourceOperation(operations, source, headerMachine) {
  if (source.processType) {
    const operation = rankOperationCandidates(operations, source).autoSelected;
    return operation ? { operation, reason: 'Page/history operation matches one ERP option; confirm against PDF' } : null;
  }
  if (!source.sourceMachineName || !headerMachine?.id || !source.jobCardNumber) return null;
  const candidates = (operations || []).filter(operation =>
    (!operation.jobCardNumber || Number(operation.jobCardNumber) === Number(source.jobCardNumber))
    && !isManualLamination(operation.operationName) && !isManualLamination(operation.machineName)
    && normalizeOperation(operation.operationName)
    && (operation.machineId ? Number(operation.machineId) === Number(headerMachine.id)
      : normalizeOperation(operation.machineName) === normalizeOperation(headerMachine.name)));
  // A machine can support several processes (e.g. PRINTING and UV COATING).
  if (!candidates.length || new Set(candidates.map(item => normalizeOperation(item.operationName))).size !== 1) return null;
  const items = candidates.length > 1 ? rankOperationItems(candidates, source) : null;
  if (items && !items.clear) return null;
  const operation = items ? candidates[items.scores.indexOf(Math.max(...items.scores))] : candidates[0];
  return { operation, reason: `PDF machine ${source.sourceMachineName} matches ${headerMachine.name}; ${items ? items.reason : 'one ERP operation on this Job Card'}; confirm against PDF` };
}

export const scodixAliasTarget = value => confirmedUvTarget(value) === 'SCODIX' ? 'SCODIX' : null;
