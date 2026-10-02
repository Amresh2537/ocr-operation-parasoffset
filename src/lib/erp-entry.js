import "server-only";
import { erpError, erpRequest } from "./erp";
import { mapCandidates, matchWarnings, validateMatch, validId } from "./erp-mapping";
import { getWorkspaceSkills } from "./workspace-skills";
import { pdfErpMasterRequest } from "./pdf-erp-cache";
import { rankMachineCandidates } from "./machine-matcher.mjs";
import { uniqueJobCards, selectCardVersion, validateCardIdentity, candidateMatch, cardConflictMessage, scopeCardOperations, operationAvailability } from "./job-card-match.mjs";
import { productionDateNeedsConfirmation } from "./production-date.mjs";
import { partyWarning } from "./production-reference.mjs";

export async function liveSelection(source, selectedCard) {
  if (!validId(source.jobCardNumber)) throw new Error("Select a valid ERP Job Card.");
  const jc = Number(source.jobCardNumber);
  const [operationsResult, machinesResult] = await Promise.all([
    pdfErpMasterRequest(`/api/schedule/operations?status=all&jobCardNumber=${jc}`),
    pdfErpMasterRequest("/api/schedule/machines"),
  ]);
  if (operationsResult.code !== 200 || !Array.isArray(operationsResult.body)) throw erpError(operationsResult, "ERP operations read");
  if (machinesResult.code !== 200 || !Array.isArray(machinesResult.body)) throw erpError(machinesResult, "ERP machines read");
  let scopedOperations = operationsResult.body;
  if (selectedCard) scopedOperations = scopeCardOperations(scopedOperations, selectedCard, selectedCard.sameNumberCards);
  const { operations, machines } = mapCandidates(scopedOperations, machinesResult.body);
  const operation = operations.find((item) => item.operationId === Number(source.selectedOperationId));
  const machine = machines.find((item) => item.id === Number(source.actualMachineId));
  return { operation, machine, operations, machines };
}

export async function verifySelectedCard(source) {
  const result = await pdfErpMasterRequest(`/api/job-cards?search=${encodeURIComponent(String(source.jobCardNumber))}`);
  if (result.code !== 200 || !Array.isArray(result.body)) throw erpError(result, "ERP Job Card verification");
  const cards = uniqueJobCards(result.body);
  const selected = selectCardVersion(cards, source);
  const conflict = validateCardIdentity(source, selected);
  if (conflict) throw new Error(conflict);
  if (selected.closed) throw new Error(`JC ${selected.jobCardNumber} (${selected.financialYear}) is closed. Select an open Job Card or reopen it in ERP.`);
  return { ...selected, sameNumberCards: cards.filter(card => card.jobCardNumber === selected.jobCardNumber) };
}

export async function assessCanonicalEntry(source) {
  const [skills, selectedCard] = await Promise.all([getWorkspaceSkills(), verifySelectedCard(source)]);
  const selection = await liveSelection(source, selectedCard);
  const { operation, machine, operations, machines } = selection;
  const canonical = {
    ...source,
    erpJobName: operation?.jobName || "",
    operationName: operation?.operationName || "",
    component: operation?.component || "",
    machineName: operation?.machineName || "",
    erpUnit: operation?.unit || "",
  };
  const availability = operationAvailability(operations, { ...source, ...skills });
  if (availability.state === "operation_not_in_erp") throw new Error(availability.message);
  const errors = validateMatch(canonical, operation, machine, skills, machines);
  if (errors.length) throw new Error(errors.join("; "));
  const warnings = matchWarnings(canonical, operation, operations, skills);
  if (candidateMatch(selectedCard, source).nameConflict) warnings.push(cardConflictMessage(source, selectedCard));
  const erpParty = selectedCard.clientName;
  const partyCaution = partyWarning(source.clientName, erpParty);
  if (partyCaution) warnings.push(partyCaution);
  if (productionDateNeedsConfirmation(source)) warnings.push(`PDF date “${source.dateSourceText || "unclear year"}” was suggested as ${source.workDate}. Check the original PDF date: outside the recent date window or day/month ambiguous.`);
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
