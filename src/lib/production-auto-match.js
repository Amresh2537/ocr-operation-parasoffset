import { applyProductionPolicy, laminationSource } from "./production-policy.mjs";
import { normalizeJobText, normalizeJobCard, candidateMatch } from "./job-card-match.mjs";
import { rankOperationCandidates } from "./operation-matcher.mjs";
import { rankMachineCandidates } from "./machine-matcher.mjs";
import { correctedSourceJobNumber } from './source-job-number.mjs';

const compact = (value) => String(value ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

function configuredAliasKey(value, aliases) {
  const key = compact(value);
  if (!key || !aliases) return null;
  const lines = String(aliases).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  for (let index = 0; index < lines.length; index += 1) {
    const pair = lines[index].split(/\s*(?:=>|=)\s*/).map(compact).filter(Boolean);
    if (pair.length === 2 && pair.includes(key)) return `workspace-alias-${index}`;
  }
  return null;
}

const JOB_NAME_NOISE = new Set(["job", "name", "title", "book", "the", "and", "many", "items", "part", "vol", "volume"]);

function normalizedJobName(value) {
  return normalizeJobText(value);
}

function jobNameTokens(value) {
  return normalizedJobName(value).split(/\s+/).filter((token) => token.length > 1 && !JOB_NAME_NOISE.has(token));
}

function diceCoefficient(left, right) {
  const a = normalizedJobName(left).replace(/\s/g, "");
  const b = normalizedJobName(right).replace(/\s/g, "");
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const pairs = new Map();
  for (let index = 0; index < a.length - 1; index += 1) {
    const pair = a.slice(index, index + 2);
    pairs.set(pair, (pairs.get(pair) || 0) + 1);
  }
  let overlap = 0;
  for (let index = 0; index < b.length - 1; index += 1) {
    const pair = b.slice(index, index + 2);
    const available = pairs.get(pair) || 0;
    if (available) {
      overlap += 1;
      pairs.set(pair, available - 1);
    }
  }
  return (2 * overlap) / (a.length + b.length - 2);
}

function tokenSimilarity(left, right) {
  const leftTokens = new Set(jobNameTokens(left));
  const rightTokens = new Set(jobNameTokens(right));
  if (!leftTokens.size || !rightTokens.size) return 0;
  const intersection = [...leftTokens].filter((token) => rightTokens.has(token)).length;
  return (2 * intersection) / (leftTokens.size + rightTokens.size);
}

function editSimilarity(left, right) {
  const a = normalizedJobName(left).replace(/\s/g, "");
  const b = normalizedJobName(right).replace(/\s/g, "");
  if (!a || !b) return 0;
  const previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let row = 1; row <= a.length; row += 1) {
    const current = [row];
    for (let column = 1; column <= b.length; column += 1) {
      current[column] = Math.min(
        current[column - 1] + 1,
        previous[column] + 1,
        previous[column - 1] + (a[row - 1] === b[column - 1] ? 0 : 1),
      );
    }
    previous.splice(0, previous.length, ...current);
  }
  return 1 - (previous[b.length] / Math.max(a.length, b.length));
}

export function jobNameSimilarity(left, right) {
  const a = normalizedJobName(left);
  const b = normalizedJobName(right);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const containment = a.length >= 4 && b.length >= 4 && (a.includes(b) || b.includes(a)) ? 0.9 : 0;
  return Math.max(
    containment,
    (diceCoefficient(a, b) * 0.65) + (tokenSimilarity(a, b) * 0.35),
    (editSimilarity(a, b) * 0.8) + (tokenSimilarity(a, b) * 0.2),
  );
}

export function rankJobCardsByName(cards, { jobName, jobNameSearch, clientName } = {}) {
  const sourceNames = [...new Set([jobNameSearch, jobName].map(normalizedJobName).filter((name) => name.length >= 3))];
  if (!sourceNames.length) return [];
  return cards.map((card) => {
    const match = candidateMatch(normalizeJobCard(card), { jobName, jobNameSearch, clientName });
    return { card, nameScore: match.score, score: match.score };
  }).sort((left, right) => right.score - left.score);
}

export function chooseJobCardByName(cards, source = {}) {
  const ranked = rankJobCardsByName(cards, source);
  const best = ranked[0];
  const runnerUp = ranked[1];
  if (!best || best.nameScore < 0.58) return null;
  if (runnerUp && best.nameScore < 0.92 && best.nameScore - runnerUp.nameScore < 0.08) return null;
  return { card: best.card, score: best.score, runnerUpScore: runnerUp?.score || 0 };
}

export function jobNameFromText(value) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  const match = text.match(/(?:^|\|)\s*(?:row:\s*)?(?:job\s*name|जॉब\s*नाम)\s*(?:is\b)?\s*(?:[-:=→>]+\s*)?(.+?)(?=\s+(?:qty|quantity|counter)\s*(?:is\b)?\s*(?:[-:=→>]+\s*)?\d|\s*\||$)/iu);
  return match?.[1]?.replace(/^[-:=→>\s]+|[-:=→>\s]+$/g, "").trim() || null;
}

export function repairExtractedJobName(entry) {
  const inferred = jobNameFromText(entry.rawText);
  if (!inferred) return entry;
  const current = String(entry.jobName || "").trim();
  const client = String(entry.clientName || "").trim();
  const splitAcrossFields = Boolean(client && current
    && normalizedJobName(`${client} ${current}`) === normalizedJobName(inferred)
    && !/(?:^|\|)\s*client\s*[:=→>-]/iu.test(String(entry.rawText || "")));
  const genericFragment = /^(?:\d+\s*)?(?:pcs?|pieces?|books?|sheets?|sets?)$/i.test(current);
  if (current && !splitAcrossFields && !genericFragment) return entry;
  const latinSearchName = /[\u0900-\u097f]/u.test(inferred) ? null : inferred;
  const replaceSearchName = !entry.jobNameSearch
    || normalizedJobName(entry.jobNameSearch) === normalizedJobName(current);
  return {
    ...entry,
    clientName: splitAcrossFields ? null : entry.clientName,
    jobName: inferred,
    jobNameSearch: replaceSearchName ? latinSearchName : entry.jobNameSearch,
  };
}

export function repairExtractedProcess(entry) {
  entry = applyProductionPolicy(entry);
  if (laminationSource(entry)) return entry;
  if (entry.operationExplicit === false) return { ...entry, processHint: entry.processType || null, processType: null, sourceOperationMissing: true };
  const header = String(entry.rawText || "").split(/\|\s*(?:Section|Row):/i)[0];
  const evidence = `${header} ${entry.sourceMachineName || ""}`.toLocaleLowerCase();
  const explicitProcesses = [
    [/folder\s*gluer|folder\s*gluing/u, "FOLDER_GLUING"],
    [/perfect\s*bind(?:ing)?/u, "PERFECT BINDING"],
    [/thread\s*sew(?:ing)?/u, "THREAD SEWING"],
    [/saddle\s*stitch(?:ing)?/u, "SADDLE STITCHING"],
    [/die\s*cut(?:ting)?/u, "DIE CUTTING"],
    [/scodix/u, "SCODIX UV"],
    [/spot\s*u\.?v\.?/u, "SPOT UV"],
    [/lamination/u, "AUTO LAMINATION"],
    [/corrugation/u, "CORRUGATION"],
    [/foiling/u, "FOILING"],
    [/folding/u, "FOLDING"],
    [/fitting/u, "FITTING"],
  ];
  // A physical row can override the page heading, for example Corrugation
  // rows written on a Folder Gluer page. Keep the row's explicit evidence.
  const rowEvidence = String(entry.rawText || '').split(/\|\s*(?:Section|Row):/i).slice(1).join(' ').toLocaleLowerCase();
  const explicitRowProcess = explicitProcesses.find(([pattern, process]) => pattern.test(rowEvidence)
    && processFamily(entry.processType) === processFamily(process));
  if (explicitRowProcess && entry.operationExplicit === true) return entry;
  const processType = explicitProcesses.find(([pattern]) => pattern.test(evidence))?.[1];
  if (!processType && processFamily(entry.processType) === "bobst") return { ...entry, processType: null };
  return processType && processFamily(entry.processType) !== processFamily(processType)
    ? { ...entry, processType }
    : entry;
}

export function repairKnownRegisterTerms(entry) {
  const evidence = `${entry.rawText || ""} ${entry.clientName || ""} ${entry.jobName || ""}`;
  if (/oxygen\s+dabur\s+200\s*ml/i.test(evidence)) {
    return {
      ...entry,
      clientName: "Paxgen",
      jobName: "Dabur 200 ml",
      jobNameSearch: "Dabur 200 ml",
      uncertainties: [...new Set([...(entry.uncertainties || []), "User-verified source correction: handwritten Paxgen was previously misread as Oxygen."])],
    };
  }
  return entry;
}

const PROCESS_PREFIXES = [
  ["primercoating", "PRIMER COATING"],
  ["uvcoating", "UV COATING"],
  ["printing", "PRINTING"],
  ["lamination", "LAMINATION"],
  ["binding", "BINDING"],
  ["counting", "COUNTING"],
  ["coating", "COATING"],
  ["graining", "GRAINING"],
  ["patti", "PATTI"],
];

export function processFamily(value, operationAliases = "") {
  const configured = configuredAliasKey(value, operationAliases);
  if (configured) return configured;
  const key = compact(value);
  if (key.includes("perfectbind") || key === "binding") return "binding";
  if (key.includes("threadsew")) return "threadsewing";
  if (key.includes("saddlestitch") || key.includes("bigsaddle")) return "saddlestitching";
  if (key.includes("shrinkpack")) return "shrinkpacking";
  if (key === "packing" || key.includes("boxing")) return "packing";
  if (key.includes("folding")) return "folding";
  if (key.includes("diecut")) return "diecutting";
  if (key.includes("foil")) return "foiling";
  if (key.includes("foldergl")) return "foldergluing";
  if (key.includes("spotuv")) return "spotuv";
  if (key.includes("corrugat")) return "corrugation";
  if (key.includes("fitting")) return "fitting";
  if (key.includes("print")) return "printing";
  if (key.includes("count")) return "counting";
  if (key.includes("laminat")) return "lamination";
  if (key.includes("coat") || key.includes("primer")) return "coating";
  if (key.includes("bind")) return "binding";
  if (key.includes("grain")) return "graining";
  if (key.includes("patti")) return "patti";
  return key;
}

export function processFromFilename(filename) {
  const basename = String(filename || "").replace(/\.pdf$/i, "");
  const key = compact(basename);
  return PROCESS_PREFIXES.find(([prefix]) => key.startsWith(prefix))?.[1] || null;
}

export function sourceJobNumber(entry) {
  return correctedSourceJobNumber(entry) ?? jobNumberFromText(entry?.rawText);
}

export function jobNumberFromText(value) {
  const text = String(value || "");
  // A physical row's label overrides the section/header inherited above it.
  const scopes = text.split(/\|\s*(?:Section|Row):/i).reverse();
  const match = scopes.map(scope => scope.match(/\bJ[O0]B\s*(?:NUMBER|N\.?\s*O\.?|N|#)?[\s.\-:/]*(\d{2,7})\b/i)).find(Boolean)
    // In this register handwriting, "JOB N" is sometimes visually transcribed as "506?".
    || text.match(/\bSECTION\s+[A-Z][^\n]{0,50}\b[5S][O0][B6]\s*\?\s*[-.:/]\s*(\d{2,7})\b/i);
  if (!match) return null;
  const jobNumber = Number(match[1]);
  return Number.isSafeInteger(jobNumber) && jobNumber > 0 ? jobNumber : null;
}

function machineKey(value, machineAliases = "") {
  const configured = configuredAliasKey(value, machineAliases);
  if (configured) return configured;
  const key = compact(value);
  return ({
    cd1024: "cd4c",
    cd4c: "cd4c",
    sm10210: "sm10p",
    sm10p: "sm10p",
    komori: "gl37",
    komoriol37: "gl37",
    komorigl37: "gl37",
    ol37: "gl37",
    gl37: "gl37",
  })[key] || key;
}

export function machineNamesMatch(left, right, machineAliases = "") {
  const a = machineKey(left, machineAliases);
  const b = machineKey(right, machineAliases);
  if (!a || !b) return false;
  return a === b || (Math.min(a.length, b.length) >= 4 && (a.includes(b) || b.includes(a)));
}

export function chooseOperation(operations, { filename, processType, reference, sourceMachineName, operationAliases = "", machineAliases = "", learnedOperationAliases = [] } = {}) {
  return rankOperationCandidates(operations, {
    filename, processType, reference, sourceMachineName,
    operationAliases, machineAliases, learnedOperationAliases,
  }).autoSelected;
}

export function chooseMachine(machines, sourceMachineName, machineAliases = "", fallbackMachineName = "", learnedMachineAliases = []) {
  const direct = rankMachineCandidates(machines, sourceMachineName, { machineAliases, learnedMachineAliases }).autoSelected;
  if (direct) return direct;
  if (sourceMachineName) return null;
  return rankMachineCandidates(machines, fallbackMachineName, { machineAliases, learnedMachineAliases }).autoSelected;
}
