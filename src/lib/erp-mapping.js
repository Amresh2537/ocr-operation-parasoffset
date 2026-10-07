import { confirmedByName } from "./review-issues.mjs";
import "server-only";
import { localShift } from "./production-duplicate.mjs";
import { confirmedUvTarget } from "./confirmed-operation-policy.mjs";
import { isManualLamination, isLamination, laminationSource, isAutoLamination, matchingMachineName, explicitShift } from "./production-policy.mjs";
import { missingSourceIdentity } from "./save-eligibility.mjs";
import { rankMachineCandidates, machineMismatchMessage } from "./machine-matcher.mjs";
import { operationMismatchMessage, rankOperationCandidates } from "./operation-matcher.mjs";
import { rowLocationKey } from "./row-identity.mjs";
import { referenceWarning } from "./production-reference.mjs";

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

export function mapCandidates(operations, machines) {
  return {
    operations: operations.filter((item) => validId(item.operationKey) && !["excluded", "completed"].includes(normalized(item.status))).map((item) => ({
      operationId: Number(item.operationKey),
      jobName: String(item.jobName || ""),
      operationName: String(item.operationName || item.type || ""),
      component: String(item.component || ""),
      itemName: String(item.itemName || ""),
      reference: String(item.reference || ""),
      jobCardNumber: item.jobCardNumber == null ? null : Number(item.jobCardNumber),
      machineName: String(item.machineName || ""),
      machineId: validId(item.machineId) ? Number(item.machineId) : null,
      unit: String(item.unit || ""),
      pendingQty: item.pendingQty == null ? null : Number(item.pendingQty),
    })),
    machines: machines.filter((item) => validId(item.id)).map((item) => ({ id: Number(item.id), name: String(item.name || "") })),
  };
}

export function validateMatch(source, operation, machine, skills = {}, machines = machine ? [machine] : []) {
  const errors = [];
  const uvTarget = confirmedUvTarget(source.processType);
  if (uvTarget && String(operation?.operationName || "").trim().toUpperCase() !== uvTarget) errors.push(`This PDF alias requires the verified ERP operation ${uvTarget}.`);
  if (missingSourceIdentity(source)) errors.push("PDF Job Name and Job No. are both missing. Save is blocked.");
  if (!validId(source.jobNumber) && !confirmedByName(source)) errors.push("PDF Job No. is missing");
  if (!validId(source.jobCardNumber)) errors.push("Select an ERP Job Card");
  const date = new Date(`${source.workDate}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(source.workDate || "") || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== source.workDate) errors.push("Production date is missing or invalid");
  if (typeof source.quantity !== "number" || !Number.isFinite(source.quantity) || source.quantity <= 0) errors.push("Quantity must be greater than zero");
  if (!operation) errors.push("Select a current ERP operation");
  if (!machine) errors.push("Select a current actual machine");
  if (operation && !operation.unit) errors.push("Selected ERP operation has no quantity unit");
  if (source.unit && operation?.unit && unitKey(source.unit) !== unitKey(operation.unit)) errors.push("PDF quantity unit does not match the ERP operation unit");
  if (source.sourceMachineName && machine) {
    const resolved = rankMachineCandidates(machines, matchingMachineName(source), skills);
    if ((!resolved.autoSelected || Number(resolved.autoSelected.id) !== Number(machine.id))
      && !source.manualMachineCorrection) errors.push(machineMismatchMessage(source.sourceMachineName, machine, machines, skills));
  }
  if (laminationSource(source) && Number(machine?.id) !== 12) errors.push("Lamination requires fixed AUTO LAMINATION machine #12; learned aliases cannot override this rule.");
  if (Number(machine?.id) === 48 || isManualLamination(machine?.name) || isManualLamination(operation?.operationName) || isManualLamination(operation?.machineName)) errors.push("Manual lamination is excluded; select AUTO lamination and an auto lamination machine.");
  if (laminationSource(source) && operation && !isLamination(operation.operationName)) errors.push("Lamination requires the AUTO lamination operation.");
  if (laminationSource(source) && machine && !isAutoLamination(machine.name)) errors.push("Lamination requires an AUTO lamination machine; manual overrides cannot bypass this rule.");
  const shift = explicitShift(source.rawHeaderText || source.rawText);
  if (shift && source.shift && shift.toLowerCase() !== String(source.shift).trim().toLowerCase()) errors.push(`PDF header shift “${shift}” conflicts with selected shift “${source.shift}”.`);
  return errors;
}

export function matchWarnings(source, operation, operations = [], skills = {}) {
  if (!operation) return [];
  const warnings = [];
  if (!source.processType) warnings.push("PDF process is missing. Check the source page before approving this ERP operation.");
  else {
    const result = rankOperationCandidates(operations.length ? operations : [operation], {
      ...source, filename: source.fileName, processType: source.processType, reference: source.reference,
      sourceMachineName: source.sourceMachineName, operationAliases: skills.operationAliases,
      learnedOperationAliases: skills.learnedOperationAliases,
    });
    const selected = result.suggestions.find((item) => item.operation.operationId === operation.operationId);
    if (!selected || selected.score < 0.9 || (result.itemMatchRequired && (result.ambiguous || selected.itemScore < .8))) warnings.push(operationMismatchMessage(source, operations.length ? operations : [operation], operation, result));
  }
  if (!source.sourceMachineName) warnings.push("PDF machine is missing. Confirm the suggested ERP machine against the source page.");
  const referenceCaution = referenceWarning(source.reference, operation.jobName, operation.component);
  if (referenceCaution) warnings.push(referenceCaution);
  if (!Number.isFinite(operation.pendingQty)) return [...warnings, "ERP pending quantity is unavailable. Verify the quantity before continuing."];
  if (operation.pendingQty < source.quantity) {
    warnings.push(`Completed quantity ${source.quantity} exceeds ERP pending quantity ${operation.pendingQty}.`);
  }
  return warnings;
}

export function semanticKey(source) {
  return [rowLocationKey(source), source.jobNumber, source.jobCardNumber, source.selectedOperationId, source.actualMachineId, source.workDate, localShift(source), source.quantity, source.unit, source.side, source.reference, source.printSpec, source.colour].map(normalized).join("|");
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
      `Shift: ${localShift(entry)}`,
      entry.shiftDefaultedToDay ? "Shift defaulted to Day" : "",
      `Drive import ${attemptId}`,
    ].filter(Boolean).join(" | "),
  };
}
