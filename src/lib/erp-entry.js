import "server-only";
import { erpError, erpRequest } from "./erp";
import { cardField, mapCandidates, matchWarnings, validateMatch, validId } from "./erp-mapping";
import { getWorkspaceSkills } from "./workspace-skills";
import { pdfErpMasterRequest } from "./pdf-erp-cache";
import { rankMachineCandidates } from "./machine-matcher.mjs";

export async function liveSelection(source) {
  if (!validId(source.jobCardNumber)) throw new Error("Select a valid ERP Job Card.");
  const jc = Number(source.jobCardNumber);
  const [operationsResult, machinesResult] = await Promise.all([
    pdfErpMasterRequest(`/api/schedule/operations?status=all&jobCardNumber=${jc}`),
    pdfErpMasterRequest("/api/schedule/machines"),
  ]);
  if (operationsResult.code !== 200 || !Array.isArray(operationsResult.body)) throw erpError(operationsResult, "ERP operations read");
  if (machinesResult.code !== 200 || !Array.isArray(machinesResult.body)) throw erpError(machinesResult, "ERP machines read");
  const { operations, machines } = mapCandidates(operationsResult.body, machinesResult.body);
  const operation = operations.find((item) => item.operationId === Number(source.selectedOperationId));
  const machine = machines.find((item) => item.id === Number(source.actualMachineId));
  return { operation, machine, operations, machines };
}

export async function verifySelectedCard(source) {
  if (!validId(source.jobNumber)) return;
  const result = await pdfErpMasterRequest(`/api/job-cards?search=${encodeURIComponent(String(source.jobNumber))}`);
  if (result.code !== 200 || !Array.isArray(result.body)) throw erpError(result, "ERP Job No. verification");
  const selected = result.body.find((card) => Number(cardField(card, ["jobCardNumber", "jobCardNo", "id"])) === Number(source.jobCardNumber));
  if (!selected) throw new Error("Selected ERP Job Card was not returned by the PDF Job No. search.");
  const selectedJob = String(cardField(selected, ["jobNumber", "jobNo", "productionJobNumber"])).trim();
  if (selectedJob !== String(source.jobNumber)) {
    throw new Error(`PDF Job No. ${source.jobNumber}; selected ERP JC ${source.jobCardNumber} has Job No. ${selectedJob || "missing"}. Select the card whose ERP Job No. matches the PDF.`);
  }
}

export async function assessCanonicalEntry(source) {
  const [skills, , selection] = await Promise.all([getWorkspaceSkills(), verifySelectedCard(source), liveSelection(source)]);
  const { operation, machine, operations, machines } = selection;
  const canonical = {
    ...source,
    erpJobName: operation?.jobName || "",
    operationName: operation?.operationName || "",
    component: operation?.component || "",
    machineName: operation?.machineName || "",
    erpUnit: operation?.unit || "",
  };
  const errors = validateMatch(canonical, operation, machine, skills, machines);
  if (errors.length) throw new Error(errors.join("; "));
  const warnings = matchWarnings(canonical, operation, operations, skills);
  if (source.dateNeedsConfirmation) warnings.push(`PDF date “${source.dateSourceText || "unclear year"}” was suggested as ${source.workDate}. Confirm the year on the PDF before saving.`);
  const resolvedMachine = rankMachineCandidates(machines, source.sourceMachineName, skills).autoSelected;
  if (source.manualMachineCorrection && source.sourceMachineName
    && Number(resolvedMachine?.id) !== Number(machine?.id)) {
    warnings.push(`PDF machine “${source.sourceMachineName}” ${resolvedMachine ? `currently resolves to ERP #${resolvedMachine.id}` : "has no verified ERP ID alias"}. Confirm ERP machine “${machine.name}” (#${machine.id}) against the PDF header; this correction will be saved.`);
  }
  return { canonical, warnings };
}

export async function validatedCanonicalEntry(source) {
  return (await assessCanonicalEntry(source)).canonical;
}

export async function findSavedCompletion(entry) {
  const result = await erpRequest("GET", `/api/schedule/operations/${entry.payload.operationId}`);
  if (result.code !== 200 || !Array.isArray(result.body?.completions)) return null;
  const matches = result.body.completions.filter((item) =>
    String(item.remarks || "").includes(entry.attemptId)
    && String(item.workDate || "").slice(0, 10) === entry.payload.workDate
    && Number(item.completedQty) === Number(entry.payload.completedQty)
    && Number(item.actualMachineId) === Number(entry.payload.actualMachineId)
    && validId(item.id));
  return matches.length === 1 ? matches[0] : null;
}
