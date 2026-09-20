const compact = (value) => String(value ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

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

export function processFamily(value) {
  const key = compact(value);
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

function machineKey(value) {
  const key = compact(value);
  return ({
    cd1024: "cd4c",
    cd4c: "cd4c",
    sm10210: "sm10p",
    sm10p: "sm10p",
  })[key] || key;
}

export function machineNamesMatch(left, right) {
  const a = machineKey(left);
  const b = machineKey(right);
  if (!a || !b) return false;
  return a === b || (Math.min(a.length, b.length) >= 4 && (a.includes(b) || b.includes(a)));
}

function referenceTokens(value) {
  return String(value || "").toLowerCase().match(/[a-z0-9]{4,}/g) || [];
}

export function chooseOperation(operations, { filename, processType, reference, sourceMachineName } = {}) {
  const wanted = processFamily(processFromFilename(filename) || processType);
  const matching = operations.filter((operation) => processFamily(operation.operationName) === wanted);
  if (!matching.length) return null;
  const tokens = referenceTokens(reference);
  return matching
    .map((operation, index) => {
      const target = `${operation.jobName || ""} ${operation.component || ""}`.toLowerCase();
      const referenceScore = tokens.reduce((score, token) => score + (target.includes(token) ? 2 : 0), 0);
      const machineScore = machineNamesMatch(sourceMachineName, operation.machineName) ? 1 : 0;
      return { operation, score: referenceScore + machineScore, index };
    })
    .sort((a, b) => b.score - a.score || a.index - b.index)[0].operation;
}

export function chooseMachine(machines, sourceMachineName) {
  return machines.find((machine) => machineNamesMatch(sourceMachineName, machine.name)) || null;
}
