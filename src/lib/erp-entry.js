import "server-only";
import { erpError, erpRequest } from "./erp";
import { cardField, mapCandidates, matchWarnings, validateMatch, validId } from "./erp-mapping";
import { getWorkspaceSkills } from "./workspace-skills";

export async function liveSelection(source) {
  if (!validId(source.jobCardNumber)) throw new Error("Select a valid ERP Job Card.");
  const jc = Number(source.jobCardNumber);
  const [operationsResult, machinesResult] = await Promise.all([
    erpRequest("GET", `/api/schedule/operations?status=all&jobCardNumber=${jc}`),
    erpRequest("GET", "/api/schedule/machines"),
  ]);
  if (operationsResult.code !== 200 || !Array.isArray(operationsResult.body)) throw erpError(operationsResult, "ERP operations read");
  if (machinesResult.code !== 200 || !Array.isArray(machinesResult.body)) throw erpError(machinesResult, "ERP machines read");
  const { operations, machines } = mapCandidates(operationsResult.body, machinesResult.body);
  const operation = operations.find((item) => item.operationId === Number(source.selectedOperationId));
  const machine = machines.find((item) => item.id === Number(source.actualMachineId));
  return { operation, machine };
}

export async function verifySelectedCard(source) {
  if (!validId(source.jobNumber)) return;
  const result = await erpRequest("GET", `/api/job-cards?search=${encodeURIComponent(String(source.jobNumber))}`);
  if (result.code !== 200 || !Array.isArray(result.body)) throw erpError(result, "ERP Job No. verification");
  const selected = result.body.find((card) => Number(cardField(card, ["jobCardNumber", "jobCardNo", "id"])) === Number(source.jobCardNumber));
  if (!selected) throw new Error("Selected ERP Job Card was not returned by the PDF Job No. search.");
  const exactJobCard = result.body.filter((card) => String(cardField(card, ["jobCardNumber", "jobCardNo", "id"])).trim() === String(source.jobNumber));
  const selectedJob = String(cardField(selected, ["jobNumber", "jobNo", "productionJobNumber"])).trim();
  if (exactJobCard.length === 1 && Number(cardField(exactJobCard[0], ["jobCardNumber", "jobCardNo", "id"])) !== Number(source.jobCardNumber)) {
    throw new Error(`PDF Job No. exactly matches ERP JC ${cardField(exactJobCard[0], ["jobCardNumber", "jobCardNo", "id"])}. Select that Job Card.`);
  }
  if (!exactJobCard.length && selectedJob !== String(source.jobNumber)) {
    throw new Error("Selected ERP record matches neither the exact Job Card nor the exact ERP Job number.");
  }
}

export async function assessCanonicalEntry(source) {
  const skills = await getWorkspaceSkills();
  await verifySelectedCard(source);
  const { operation, machine } = await liveSelection(source);
  const canonical = {
    ...source,
    erpJobName: operation?.jobName || "",
    operationName: operation?.operationName || "",
    component: operation?.component || "",
    machineName: operation?.machineName || "",
    erpUnit: operation?.unit || "",
  };
  const errors = validateMatch(canonical, operation, machine, skills);
  if (errors.length) throw new Error(errors.join("; "));
  return { canonical, warnings: matchWarnings(canonical, operation) };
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
