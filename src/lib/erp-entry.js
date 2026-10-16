import "server-only";
import { completionShift } from "./production-duplicate.mjs";
import { usablePrevalidation } from "./save-prevalidation.mjs";
import { jobNumberMatch, jobNumberReviewBlock, jobIdentityConflict, identityResolutionBlock } from "./job-number-review.mjs";
import { applyProductionPolicy, eligibleMachines, matchingMachineName, extractedQuantityWarning } from "./production-policy.mjs";
import { pendingQuantityBlock } from "./quantity-guard.mjs";
import { hasConfirmedMachineSelection } from "./machine-review.mjs";
import { matchingSkills } from "./learned-rules-store";
import { operationSelectionRequired } from "./source-operation.mjs";
import { missingSourceIdentity, saveError } from "./save-eligibility.mjs";
import { erpError, erpRequest } from "./erp";
import { mapCandidates, matchWarnings, validateMatch, validId } from "./erp-mapping";
import { getWorkspaceSkills } from "./workspace-skills";
import { pdfErpMasterRequest } from "./pdf-erp-cache";
import { rankMachineCandidates } from "./machine-matcher.mjs";
import { uniqueJobCards, selectCardVersion, validateCardIdentity, candidateMatch, cardConflictMessage, scopeCardOperations, operationAvailability } from "./job-card-match.mjs";
import { productionDateNeedsConfirmation } from "./production-date.mjs";
import { partyWarning } from "./production-reference.mjs";
import { quantityUnitWarning } from "./quantity-unit.mjs";

export async function liveSelection(source, selectedCard, prefetchedResults) {
  if (!validId(source.jobCardNumber)) throw new Error("Select a valid ERP Job Card.");
  const jc = Number(source.jobCardNumber);
  const [operationsResult, machinesResult] = prefetchedResults || await Promise.all([
    pdfErpMasterRequest(`/api/schedule/operations?status=all&jobCardNumber=${jc}`),
    pdfErpMasterRequest("/api/schedule/machines"),
  ]);
  if (operationsResult.code !== 200 || !Array.isArray(operationsResult.body)) throw erpError(operationsResult, "ERP operations read");
  if (machinesResult.code !== 200 || !Array.isArray(machinesResult.body)) throw erpError(machinesResult, "ERP machines read");
  let scopedOperations = operationsResult.body;
  if (selectedCard) scopedOperations = scopeCardOperations(scopedOperations, selectedCard, selectedCard.sameNumberCards);
  const { operations, machines: allMachines } = mapCandidates(scopedOperations, machinesResult.body);
  const machines = eligibleMachines(allMachines, source);
  const operation = operations.find((item) => item.operationId === Number(source.selectedOperationId));
  const machine = machines.find((item) => item.id === Number(source.actualMachineId));
  return { operation, machine, operations, machines };
}

export async function verifySelectedCard(source, { fresh = false } = {}) {
  const result = await (fresh ? path => erpRequest("GET", path) : pdfErpMasterRequest)(`/api/job-cards?search=${encodeURIComponent(String(source.jobCardNumber))}`);
  if (result.code !== 200 || !Array.isArray(result.body)) throw erpError(result, "ERP Job Card verification");
  const cards = uniqueJobCards(result.body);
  const selected = selectCardVersion(cards, source);
  const conflict = validateCardIdentity(source, selected);
  if (conflict) throw new Error(conflict);
  if (selected.closed) throw new Error(`JC ${selected.jobCardNumber} (${selected.financialYear}) is closed. Select an open Job Card or reopen it in ERP.`);
  return { ...selected, sameNumberCards: cards.filter(card => card.jobCardNumber === selected.jobCardNumber) };
}

export async function assessCanonicalEntry(source, { manualMachineCorrection = false, freshOperations = false, confirmJobNumberMatch = false, conflictResolutionNote = "", operationDetail = null, measure = (_step, action) => action() } = {}) {
  source = applyProductionPolicy(source);
  if (operationSelectionRequired(source)) throw saveError("operation_missing", "Operation missing. Reviewer must select and confirm the ERP operation.");
  if (missingSourceIdentity(source)) {
    console.info(JSON.stringify({ event: "production_match_blocked", jobCardNumber: source.jobCardNumber, reasonCode: "missing_job_name", hasSourceJobNumber: false, hasSourceJobName: false }));
    throw saveError("missing_job_name", "PDF Job Name and Job No. are both missing. Save is blocked.");
  }
  if (!validId(source.jobCardNumber)) throw new Error("Select a valid ERP Job Card.");
  if (operationDetail && usablePrevalidation(source)) {
    const [fresh, freshCard] = await Promise.all([operationDetail, measure("erp-jobcard-fresh-state", () => verifySelectedCard(source, { fresh: true }))]);
    const detail = fresh?.body;
    const cached = source.savePrevalidation;
    if (fresh?.code !== 200) throw erpError(fresh || {}, 'ERP operation detail read');
    if (fresh?.code !== 200 || Number(detail?.operationKey || detail?.operationId) !== Number(source.selectedOperationId) || !detail?.operationName || !Object.hasOwn(detail, 'pendingQty')) throw saveError('duplicate_check_unavailable', 'Fresh ERP operation detail is incomplete; save was blocked.');
    if (detail.jobCardNumber != null && Number(detail.jobCardNumber) !== Number(source.jobCardNumber)) throw saveError('operation_missing', 'Fresh operation belongs to a different Job Card.');
    if (/closed|cancelled|canceled/i.test(String(detail.jobCardStatus || ''))) throw saveError('job_card_closed', 'The ERP Job Card is closed.');
    if (detail.operationName === cached.operationName && detail.unit === cached.erpUnit) {
      if (freshCard.cardKey !== cached.selectedCard.cardKey) throw saveError("master_state_changed", "ERP Job Card identity changed since approval. Re-review this row.");
      const numberBlock = jobNumberReviewBlock(source, freshCard);
      const identityBlock = identityResolutionBlock(source, freshCard);
      if (numberBlock || identityBlock) throw saveError((identityBlock || numberBlock).reasonCode, (identityBlock || numberBlock).reason);
      const machine = { id: source.actualMachineId, name: cached.actualMachineName };
      const { operations } = mapCandidates([{ ...detail, operationKey: Number(source.selectedOperationId) }], []);
      const operation = operations[0];
      const canonical = { ...source, manualMachineCorrection: true, operationName: detail.operationName, machineName: detail.machineName || source.machineName, erpJobName: detail.jobName || source.erpJobName, erpPendingQuantity: { operationId: Number(source.selectedOperationId), pendingQty: detail.pendingQty } };
      const errors = validateMatch(canonical, operation, machine, {}, [machine]);
      if (errors.length) throw new Error(errors.join('; '));
      if (detail.jobName && detail.jobName !== source.erpJobName) throw saveError('master_state_changed', 'ERP job name changed since approval. Re-review this row.');
      const warnings = [...cached.warnings.filter(note => !/exceeds ERP pending quantity|^Qty [\d.]+, (?:ERP )?pending|ERP pending quantity is unavailable/.test(note)), ...extractedQuantityWarning(canonical)];
      const unitWarning = quantityUnitWarning(canonical, operation);
      if (unitWarning) warnings.push(unitWarning);
      const excess = pendingQuantityBlock(canonical.quantity, detail.pendingQty);
      if (excess) warnings.push(excess.reason);
      if (detail.pendingQty == null || !Number.isFinite(Number(detail.pendingQty))) warnings.push('ERP pending quantity is unavailable. Verify the quantity before continuing.');
      return { canonical, warnings: [...new Set(warnings)], selectedCard: freshCard, prevalidationUsed: true };
    }
  }
  const [skills, selectedCard, masterResults, freshDetail] = await Promise.all([
    measure("db-matching-rules", () => getWorkspaceSkills().then(skills => matchingSkills(source, skills))), measure("erp-jobcard-master", () => verifySelectedCard(source, { fresh: freshOperations })),
    Promise.all([
      measure("erp-operation-context", () => (freshOperations && !operationDetail ? path => erpRequest("GET", path) : pdfErpMasterRequest)(`/api/schedule/operations?status=all&jobCardNumber=${Number(source.jobCardNumber)}`)),
      measure("erp-machine-master", () => pdfErpMasterRequest("/api/schedule/machines")),
    ]),
    operationDetail,
  ]);
  if (operationDetail) {
    const detail = freshDetail?.body;
    if (freshDetail?.code !== 200) throw erpError(freshDetail || {}, 'ERP operation detail read');
    if (freshDetail?.code !== 200 || Number(detail?.operationKey || detail?.operationId) !== Number(source.selectedOperationId)
      || !detail?.operationName || !Object.hasOwn(detail, 'pendingQty')) {
      throw saveError('duplicate_check_unavailable', 'Fresh ERP operation detail is incomplete; save was blocked.');
    }
    let operations = masterResults[0];
    if (operations.code !== 200 || !Array.isArray(operations.body)) throw erpError(operations, 'ERP operations read');
    if (!operations.body.some(item => Number(item.operationKey || item.operationId) === Number(source.selectedOperationId))) {
      operations = await erpRequest('GET', `/api/schedule/operations?status=all&jobCardNumber=${Number(source.jobCardNumber)}`);
      if (operations.code !== 200 || !Array.isArray(operations.body) || !operations.body.some(item => Number(item.operationKey || item.operationId) === Number(source.selectedOperationId))) throw saveError('operation_missing', 'Selected operation does not belong to this ERP Job Card.');
    }
    if (detail.jobCardNumber != null && Number(detail.jobCardNumber) !== Number(source.jobCardNumber)) throw saveError('operation_missing', 'Fresh operation detail belongs to a different Job Card.');
    masterResults[0] = { ...operations, body: [...operations.body.filter(item => Number(item.operationKey || item.operationId) !== Number(source.selectedOperationId)), { ...detail, operationKey: Number(source.selectedOperationId) }] };
  }
  const numberBlock = jobNumberReviewBlock(source, selectedCard);
  if (numberBlock && !confirmJobNumberMatch) throw saveError(numberBlock.reasonCode, numberBlock.reason);
  const identityBlock = identityResolutionBlock(source, selectedCard);
  if (identityBlock && String(conflictResolutionNote).trim().length < 3) throw saveError(identityBlock.reasonCode, identityBlock.reason);
  return measure("matching-logic", async () => {
  const selection = await liveSelection(source, selectedCard, masterResults);
  const { operation, machine, operations, machines } = selection;
  const canonical = {
    ...source,
    jobCardKey: selectedCard.cardKey,
    jobNumberMatchRequired: jobNumberMatch(source, selectedCard),
    jobIdentityConflict: jobIdentityConflict(source, selectedCard),
    manualMachineCorrection: manualMachineCorrection || hasConfirmedMachineSelection(source),
    erpJobName: operation?.jobName || "",
    operationName: operation?.operationName || "",
    component: operation?.component || "",
    machineName: operation?.machineName || "",
    actualMachineName: machine?.name || "",
    erpUnit: operation?.unit || "",
    erpPendingQuantity: { operationId: Number(source.selectedOperationId), pendingQty: operation?.pendingQty ?? null },
  };
  const availability = operationAvailability(operations, { ...source, ...skills });
  if (availability.state === "operation_not_in_erp") throw saveError("operation_not_in_erp", availability.message);
  const errors = validateMatch(canonical, operation, machine, skills, machines);
  if (errors.length) throw new Error(errors.join("; "));
  const warnings = [...matchWarnings(canonical, operation, operations, skills), ...extractedQuantityWarning(canonical)];
  const quantityBlock = pendingQuantityBlock(canonical.quantity, operation?.pendingQty);
  if (quantityBlock) warnings.push(quantityBlock.reason);
  const identityResolved = jobIdentityConflict(source, selectedCard) && (!identityBlock || String(conflictResolutionNote).trim().length >= 3);
  if (!identityResolved && candidateMatch(selectedCard, source).nameConflict) warnings.push(cardConflictMessage(source, selectedCard));
  const erpParty = selectedCard.clientName;
  const partyCaution = partyWarning(source.clientName, erpParty);
  if (partyCaution && !identityResolved) warnings.push(partyCaution);
  if (productionDateNeedsConfirmation(source)) warnings.push(`PDF date “${source.dateSourceText || "unclear year"}” was suggested as ${source.workDate}. Check the original PDF date: outside the recent date window or day/month ambiguous.`);
  const resolvedMachine = rankMachineCandidates(machines, matchingMachineName(source), skills).autoSelected;
  if (canonical.manualMachineCorrection && source.sourceMachineName
    && Number(resolvedMachine?.id) !== Number(machine?.id)) {
    warnings.push(`PDF machine “${source.sourceMachineName}” ${resolvedMachine ? `currently resolves to ERP #${resolvedMachine.id}` : "has no verified ERP ID alias"}. Confirm ERP machine “${machine.name}” (#${machine.id}) against the PDF header; this correction will be saved.`);
  }
  return { canonical, warnings, selectedCard };
  });
}

export async function validatedCanonicalEntry(source) {
  return (await assessCanonicalEntry(source)).canonical;
}

export async function findSavedCompletion(entry) {
  const result = await erpRequest("GET", `/api/schedule/operations/${entry.payload.operationId}`);
  if (result.code !== 200 || !Array.isArray(result.body?.completions)) return null;
  const matches = result.body.completions.filter((item) =>
    (item.operationId == null || Number(item.operationId) === Number(entry.payload.operationId))
    && (item.jobCardNumber == null || Number(item.jobCardNumber) === Number(entry.jobCardNumber))
    && String(item.remarks || "").includes(entry.attemptId)
    && String(item.workDate || "").slice(0, 10) === entry.payload.workDate
    && Number(item.completedQty) === Number(entry.payload.completedQty)
    && Number(item.actualMachineId) === Number(entry.payload.actualMachineId)
    && (!completionShift(entry.payload) || completionShift(item) === completionShift(entry.payload))
    && validId(item.id));
  return matches.length === 1 ? matches[0] : null;
}
