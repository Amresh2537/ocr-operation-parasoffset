import { eligibleMachines, isLamination, isAutoLamination, explicitShift, matchingMachineName } from "./production-policy.mjs";
import { machineAliases as configuredAliases } from "../config/machine-aliases.mjs";
import { rankOperationCandidates } from "./operation-matcher.mjs";

export const normalizeMachine = (value) => String(value || "").normalize("NFKC").toLocaleLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\s+/g, " ").trim();

function similarity(left, right) {
  if (!left || !right) return 0;
  if (left === right) return 1;
  const a = left.split(" ");
  const b = right.split(" ");
  const common = a.filter((part) => b.includes(part)).length;
  const tokenScore = 2 * common / (a.length + b.length);
  const x = left.replace(/ /g, "");
  const y = right.replace(/ /g, "");
  let previous = Array.from({ length: y.length + 1 }, (_, index) => index);
  for (let row = 1; row <= x.length; row += 1) {
    const current = [row];
    for (let column = 1; column <= y.length; column += 1) current[column] = Math.min(
      current[column - 1] + 1, previous[column] + 1,
      previous[column - 1] + Number(x[row - 1] !== y[column - 1]),
    );
    previous = current;
  }
  return Math.max(tokenScore, 1 - previous[y.length] / Math.max(x.length, y.length));
}

function aliasesFor(machine, workspaceAliases, learnedAliases) {
  const names = [machine.name];
  for (const item of configuredAliases) if ((item.id && Number(item.id) === Number(machine.id))
    || (item.erpName && normalizeMachine(item.erpName) === normalizeMachine(machine.name))) names.push(...item.aliases);
  for (const item of learnedAliases || []) if (Number(item.machineId) === Number(machine.id)) names.push(item.sourceName);
  for (const line of String(workspaceAliases || "").split(/\r?\n/)) {
    const pair = line.split(/\s*(?:=>|=)\s*/).map((part) => part.trim());
    if (pair.length === 2 && (normalizeMachine(pair[1]) === normalizeMachine(machine.name) || pair[1] === `#${machine.id}`)) names.push(pair[0]);
  }
  return names.map(normalizeMachine).filter(Boolean);
}

export function rankMachineCandidates(machines, sourceName, { machineAliases = "", learnedMachineAliases = [] } = {}) {
  const term = normalizeMachine(isLamination(sourceName) ? "AUTO LAMINATION" : sourceName);
  const suggestions = eligibleMachines(machines, { sourceMachineName: sourceName }).map((machine) => {
    const names = aliasesFor(machine, machineAliases, learnedMachineAliases);
    if (isAutoLamination(machine.name)) names.push(normalizeMachine("AUTO LAMINATION"));
    const exact = term && names.includes(term);
    const score = exact ? 1 : Math.max(0, ...names.map((name) => similarity(term, name)));
    const learned = (learnedMachineAliases || []).some(item => Number(item.machineId) === Number(machine.id) && normalizeMachine(item.sourceName) === term);
    const reason = exact && learned ? "Saved reviewer correction" : exact ? term === normalizeMachine(machine.name) ? "ERP name" : "Verified alias" : "Name similarity";
    return { machine, score, reason };
  }).sort((a, b) => b.score - a.score || Number(a.machine.id) - Number(b.machine.id));
  const best = suggestions[0];
  const second = suggestions[1];
  const ambiguous = Boolean(best && second && best.score - second.score < 0.08);
  const confidence = !best || best.score < 0.65 ? "low" : best.reason !== "Name similarity" ? "high" : "medium";
  return { term: sourceName, suggestions: suggestions.slice(0, 3).filter((item) => item.score >= 0.35),
    confidence, ambiguous, autoSelected: confidence === "high" && !ambiguous ? best.machine : null };
}

export function machineMismatchMessage(sourceName, machine, machines, skills = {}) {
  const result = rankMachineCandidates(machines, sourceName, skills);
  const selected = result.suggestions.find((item) => Number(item.machine.id) === Number(machine?.id));
  const why = result.ambiguous ? "several ERP machines match similarly" : result.autoSelected && Number(result.autoSelected.id) !== Number(machine?.id)
    ? `the PDF alias resolves to ERP machine #${result.autoSelected.id}, a different ERP machine ID` : "no verified alias or confident unique match resolves to this ERP machine ID";
  return `PDF machine “${sourceName}” does not match ERP machine “${machine?.name || "none"}” (#${machine?.id || "?"}): ${why}.`;
}

export function headerShift(rawText) {
  return explicitShift(rawText) || 'Day';
}

export function suggestProductionMachine(machines, source, operations = [], skills = {}) {
  const header = rankMachineCandidates(eligibleMachines(machines, source), matchingMachineName(source), skills);
  if (header.autoSelected) return { machine: header.autoSelected, source: header.suggestions[0]?.reason === "Saved reviewer correction" ? "learned" : "header alias" };
  if (source.sourceMachineName) return { machine: null, source: null };
  const matching = rankOperationCandidates(operations, { ...source, ...skills }).matchedOperations;
  if (!matching.length) return { machine: null, source: null };
  const resolved = matching.map(operation => machines.find(machine => Number(machine.id) === Number(operation.machineId)) || rankMachineCandidates(machines, operation.machineName, skills).autoSelected);
  const ids = new Set(resolved.filter(Boolean).map(machine => machine.id));
  return resolved.every(Boolean) && ids.size === 1 ? { machine: resolved[0], source: "unique" } : { machine: null, source: null };
}
