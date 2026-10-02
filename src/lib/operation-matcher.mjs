import { operationAliases } from "../config/operation-aliases.mjs";

export function normalizeOperation(value) {
  return String(value || "").normalize("NFKC").toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\s+/g, " ").trim();
}

export function operationGroup({ filename, processType } = {}) {
  const file = normalizeOperation(filename);
  if (/\bpost\s*press\b/.test(file)) return "post_press";
  if (/\bbind(?:ing)?\b/.test(file)) return "binding";
  if (/\bprint(?:ing)?\b/.test(file)) return "printing";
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
  for (const line of String(workspaceAliases || "").split(/\r?\n/)) {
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
  const dieMachine = Number(source.machineId || source.actualMachineId) === 11
    || /\bbobst\s*102\b/i.test(String(source.sourceMachineName || ""));
  const inferredProcess = dieMachine && (!source.processType || normalizeOperation(source.processType) === "bobst") ? "DIE CUTTING" : "";
  const pdfTerm = inferredProcess || source.processType || source.fallbackProcess || "";
  const group = source.group || operationGroup(source);
  const normalizedPdf = normalizeOperation(pdfTerm);
  const pdfCanonical = canonicalTerm(pdfTerm, group, source.operationAliases);
  const learned = (source.learnedOperationAliases || []).find((item) =>
    item.group === group && item.sourceKey === normalizedPdf);
  const eligible = dieMachine ? (operations || []).filter((operation) => canonicalTerm(operation.operationName, "post_press") === "post_press:die cutting") : (operations || []);
  const ranked = eligible.map((operation) => {
    const erpTerm = operation.operationName || "";
    const normalizedErp = normalizeOperation(erpTerm);
    const erpCanonical = canonicalTerm(erpTerm, group, source.operationAliases);
    let score = normalizedPdf && normalizedPdf === normalizedErp ? 1 : 0;
    let reason = score ? "Exact normalized name" : "Text similarity";
    if (pdfCanonical && pdfCanonical === erpCanonical) { score = 0.98; reason = "Configured process alias"; }
    if (normalizedPdf && learned && normalizeOperation(learned.erpName) === normalizedErp) {
      score = 1; reason = "Saved reviewer correction";
    }
    if (!score) score = normalizedPdf ? lexicalScore(normalizedPdf, normalizedErp) : 0;
    const machine = normalizeOperation(source.sourceMachineName);
    const targetMachine = normalizeOperation(operation.machineName);
    const machineBonus = machine && targetMachine && (machine === targetMachine || machine.includes(targetMachine) || targetMachine.includes(machine)) ? 0.025 : 0;
    const reference = normalizeOperation(source.reference);
    const target = normalizeOperation(`${operation.jobName || ""} ${operation.component || ""}`);
    const referenceBonus = reference && reference.split(" ").some((token) => token.length >= 4 && target.includes(token)) ? 0.025 : 0;
    return { operation, score: Math.min(1, score + machineBonus + referenceBonus), reason };
  }).sort((a, b) => b.score - a.score || Number(a.operation.operationId || 0) - Number(b.operation.operationId || 0));
  const best = ranked[0];
  const second = ranked[1];
  const confidence = !best || best.score < 0.55 ? "low" : best.score < 0.9 ? "medium" : "high";
  const unique = !second || best.score - second.score >= 0.08;
  return {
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
  const why = !result.pdfTerm ? "PDF process is missing" : result.ambiguous ? "multiple options are similarly ranked" : `selected option “${selectedName}” has low similarity`;
  return `PDF process “${result.pdfTerm || "missing"}” could not be matched confidently. ERP options: ${options}. Reason: ${why}. Check the source page and choose the correct operation.`;
}
