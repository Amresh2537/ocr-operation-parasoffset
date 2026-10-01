import "server-only";
import { rankMachineCandidates, machineMismatchMessage, headerShift } from "./machine-matcher.mjs";
import { operationMismatchMessage, rankOperationCandidates } from "./operation-matcher.mjs";
import { rowLocationKey } from "./row-identity.mjs";

export function validId(value) {
  return /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) && Number(value) > 0;
}

export function cardField(card, names) {
  for (const name of names) {
    const value = card?.[name];
    if (value !== undefined && value !== null && String(value).trim()) return value;
  }
  return "";
}

const normalized = (value) => String(value ?? "").trim().toLowerCase();
const compact = (value) => normalized(value).replace(/[^a-z0-9]/g, "");

function unitKey(value) {
  const key = compact(value);
  if (["sheet", "sheets"].includes(key)) return "sheet";
  if (["piece", "pieces", "pc", "pcs"].includes(key)) return "piece";
  if (["book", "books"].includes(key)) return "book";
  return key;
}

function referenceTokens(value) {
  const text = String(value || "").toUpperCase();
  const prefixed = text.match(/[A-Z]{2,}\s*-?\s*\d+[A-Z0-9-]*/g) || [];
  const long = text.match(/[A-Z0-9]{5,}/g) || [];
  return [...new Set(prefixed.concat(long).map((item) => item.replace(/[^A-Z0-9]/g, "")))];
}

export function mapCandidates(operations, machines) {
  return {
    operations: operations.filter((item) => validId(item.operationKey) && !["excluded", "completed"].includes(normalized(item.status))).map((item) => ({
      operationId: Number(item.operationKey),
      jobName: String(item.jobName || ""),
      operationName: String(item.operationName || item.type || ""),
      component: String(item.component || ""),
      machineName: String(item.machineName || ""),
      unit: String(item.unit || ""),
      pendingQty: item.pendingQty == null ? null : Number(item.pendingQty),
    })),
    machines: machines.filter((item) => validId(item.id)).map((item) => ({ id: Number(item.id), name: String(item.name || "") })),
  };
}

export function validateMatch(source, operation, machine, skills = {}, machines = machine ? [machine] : []) {
  const errors = [];
  if (!validId(source.jobNumber) && !validId(source.jobCardNumber)) errors.push("PDF Job No. or Job Card No. is missing");
  if (!validId(source.jobCardNumber)) errors.push("Select an ERP Job Card");
  const date = new Date(`${source.workDate}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(source.workDate || "") || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== source.workDate) errors.push("Production date is missing or invalid");
  if (typeof source.quantity !== "number" || !Number.isFinite(source.quantity) || source.quantity <= 0) errors.push("Quantity must be greater than zero");
  if (!operation) errors.push("Select a current ERP operation");
  if (!machine) errors.push("Select a current actual machine");
  if (operation && !operation.unit) errors.push("Selected ERP operation has no quantity unit");
  if (source.unit && operation?.unit && unitKey(source.unit) !== unitKey(operation.unit)) errors.push("PDF quantity unit does not match the ERP operation unit");
  if (source.sourceMachineName && machine) {
    const resolved = rankMachineCandidates(machines, source.sourceMachineName, skills);
    if ((!resolved.autoSelected || Number(resolved.autoSelected.id) !== Number(machine.id))
      && !source.manualMachineCorrection) errors.push(machineMismatchMessage(source.sourceMachineName, machine, machines, skills));
  }
  const shift = headerShift(source.rawText);
  if (shift && source.shift && shift.toLowerCase() !== String(source.shift).trim().toLowerCase()) errors.push(`PDF header shift “${shift}” conflicts with selected shift “${source.shift}”.`);
  return errors;
}

export function matchWarnings(source, operation, operations = [], skills = {}) {
  if (!operation) return [];
  const warnings = [];
  if (!source.processType) warnings.push("PDF process is missing. Check the source page before approving this ERP operation.");
  else {
    const result = rankOperationCandidates(operations.length ? operations : [operation], {
      filename: source.fileName, processType: source.processType, reference: source.reference,
      sourceMachineName: source.sourceMachineName, operationAliases: skills.operationAliases,
      learnedOperationAliases: skills.learnedOperationAliases,
    });
    const selected = result.suggestions.find((item) => item.operation.operationId === operation.operationId);
    if (!selected || selected.score < 0.9) warnings.push(operationMismatchMessage(source, operations.length ? operations : [operation], operation, result));
  }
  if (!source.sourceMachineName) warnings.push("PDF machine is missing. Confirm the suggested ERP machine against the source page.");
  const tokens = referenceTokens(source.reference).filter((token) => !/^SETNO?\d+$/.test(token));
  const target = compact(`${operation.jobName || ""} ${operation.component || ""}`);
  if (tokens.length && !tokens.some((token) => target.includes(token.toLowerCase()))) warnings.push(`PDF reference “${source.reference}” is not visible in ERP job “${operation.jobName || "?"}” / component “${operation.component || "?"}”. Confirm it as secondary evidence.`);
  if (source.clientName && operation.partyName && compact(source.clientName) !== compact(operation.partyName)) warnings.push(`PDF party “${source.clientName}” differs from ERP party “${operation.partyName}”. Confirm the Job No. match.`);
  if (!validId(source.jobNumber)) warnings.push("The PDF Job No. is missing. Confirm the selected ERP Job Card manually using the Job Name and source page.");
  if (!Number.isFinite(operation.pendingQty)) return [...warnings, "ERP pending quantity is unavailable. Verify the quantity before continuing."];
  if (operation.pendingQty < source.quantity) {
    warnings.push(`Completed quantity ${source.quantity} exceeds ERP pending quantity ${operation.pendingQty}.`);
  }
  return warnings;
}

export function semanticKey(source) {
  return [rowLocationKey(source), source.jobNumber, source.jobCardNumber, source.selectedOperationId, source.actualMachineId, source.workDate, source.quantity, source.unit, source.side, source.reference, source.printSpec, source.colour].map(normalized).join("|");
}

export function completionPayload(entry, attemptId) {
  const generatedRemarks = [
    `File ${entry.fileName || entry.driveFileId} page ${entry.page} row ${entry.sourceRow}`,
    `Register Job No. ${entry.jobNumber || "?"}`,
    `ERP JC ${entry.jobCardNumber}`,
    `Client ${entry.clientName || "?"}`,
    `Reference ${entry.reference || "?"}`,
    `Colour ${entry.colour || "?"}`,
    `Print spec ${entry.printSpec || "?"}`,
    `PDF machine ${entry.sourceMachineName || "?"}`,
    `ERP ${entry.operationName} / ${entry.component}`,
    entry.side ? `Side ${entry.side}` : "",
  ].filter(Boolean).join(" | ");
  return {
    operationId: Number(entry.selectedOperationId),
    actualMachineId: Number(entry.actualMachineId),
    workDate: entry.workDate,
    completedQty: entry.quantity,
    operator: entry.operator || null,
    recordedBy: "nextjs:drive-import",
    remarks: [
      entry.remarks || generatedRemarks,
      `Drive import ${attemptId}`,
    ].filter(Boolean).join(" | "),
  };
}
