import { productionEntryProjection, readinessCandidateSummaries } from "@/lib/entry-projections.mjs";
import { duplicateMessage, productionDuplicateKey } from "@/lib/production-duplicate.mjs";
import { matchingSkills } from "@/lib/learned-rules-store";
import { jobNumberMatch } from "@/lib/job-number-review.mjs";
import { applyProductionPolicy, eligibleMachines, matchingMachineName } from "@/lib/production-policy.mjs";
import { sourceOperationMissing, READINESS_VERSION } from "@/lib/source-operation.mjs";
import { database } from "@/lib/mongodb";
import { erpError, requireErpSession } from "@/lib/erp";
import { mapCandidates, matchWarnings, validateMatch } from "@/lib/erp-mapping";
import { missingSourceIdentity } from "@/lib/save-eligibility.mjs";
import { chooseMachine, jobNumberFromText, processFamily } from "@/lib/production-auto-match";
import { rankOperationCandidates, suggestMissingSourceOperation } from "@/lib/operation-matcher.mjs";
import { headerShift, rankMachineCandidates, suggestProductionMachine } from "@/lib/machine-matcher.mjs";
import { discoverJobCards, cardConflictMessage, operationAvailability, scopeCardOperations } from "@/lib/job-card-match.mjs";
import { productionDateNeedsConfirmation } from "@/lib/production-date.mjs";
import { errorResponse } from "@/lib/http";
import { getWorkspaceSkills } from "@/lib/workspace-skills";
import { pdfErpMasterRequest } from "@/lib/pdf-erp-cache";

export const runtime = "nodejs";
export const maxDuration = 300;

const comparisonKey = (entry) => [entry.jobCardNumber, entry.selectedOperationId, entry.quantity].map(String).join("|");
const submissionKey = productionDuplicateKey;

export async function POST() {
  try {
    await requireErpSession();
    const db = await database();
    const baseSkills = await getWorkspaceSkills();
    const pendingFilter = {
      status: "PENDING_REVIEW",
      attemptId: { $exists: false },
      "autoReadiness.version": { $ne: READINESS_VERSION },
    };
    const entries = await db.collection("entries").find(pendingFilter, { projection: productionEntryProjection }).sort({ createdAt: -1 }).limit(40).toArray();
    if (!entries.length) return Response.json({ message: "Readiness checks are complete for all pending rows.", checked: 0, remaining: 0 });

    const machinesResult = await pdfErpMasterRequest("/api/schedule/machines");
    if (machinesResult.code !== 200 || !Array.isArray(machinesResult.body)) throw erpError(machinesResult, "ERP machines read");
    const machines = eligibleMachines(mapCandidates([], machinesResult.body).machines);
    const submitted = await db.collection("entries").find({
      status: { $in: ["MATCHED", "SENDING", "VERIFICATION_REQUIRED", "SAVED"] },
      selectedOperationId: { $exists: true },
      actualMachineId: { $exists: true },
    }, { projection: productionEntryProjection }).toArray();
    const submittedDates = new Map();
    for (const row of submitted) {
      const key = comparisonKey(row);
      if (!submittedDates.has(key)) submittedDates.set(key, []);
      submittedDates.get(key).push(row);
    }

    const cardsCache = new Map();
    const operationsCache = new Map();
    let ready = 0;
    let warning = 0;
    let review = 0;

    for (const storedEntry of entries) {
      let entry = applyProductionPolicy(sourceOperationMissing(storedEntry) ? { ...storedEntry, processType: null } : storedEntry);
      const skills = await matchingSkills(entry, baseSkills);
      if (sourceOperationMissing(entry)) entry = { ...entry, processType: storedEntry.pageOperationReview?.operationName || skills.inferredOperation?.name || null };
      let jobNumberMatchRequired = false;
      const remarks = [];
      let state = "REVIEW_REQUIRED";
      let jobCardNumber = null;
      let jobNameMatchScore = null;
      let matchedBy = null;
      let operation = null;
      let operationMatch = null;
      let machine = chooseMachine(machines, matchingMachineName(entry), skills.machineAliases, "", skills.learnedMachineAliases);
      let candidateCount = 0;
      let candidates = [];
      let jobCardKey = null;
      let resolutionState = "needs_review";
      let jobCardState = "needs_review";
      const inferredJobNumber = jobNumberFromText(entry.rawText) || entry.jobNumber || jobNumberFromText(entry.sourceRow);
      try {
        if (missingSourceIdentity({ ...entry, jobNumber: inferredJobNumber })) throw new Error("PDF Job Name and Job No. are both missing. Save is blocked.");
        const jobNameLookup = String(entry.jobNameSearch || entry.jobName || "").trim();
        const lookup = inferredJobNumber || jobNameLookup;
        if (!lookup) throw new Error("Both the PDF Job No. and a readable Job Name are missing. Select a Job Card manually.");
        const jobKey = JSON.stringify([inferredJobNumber, entry.jobName, entry.jobNameSearch, entry.clientName, entry.reference, entry.processType]);
        if (!cardsCache.has(jobKey)) cardsCache.set(jobKey, await discoverJobCards({ ...entry, ...skills, jobNumber: inferredJobNumber }, pdfErpMasterRequest));
        const searchResult = cardsCache.get(jobKey);
        candidateCount = searchResult.cards.length;
        candidates = readinessCandidateSummaries(searchResult.cards);
        jobCardState = searchResult.needsReview ? "needs_review" : "suggested";
        const card = searchResult.suggested;
        if (!card) throw new Error(inferredJobNumber ? `PDF Job No. ${inferredJobNumber} was not found in ERP. Verify the source number before choosing a name match manually.` : "No ERP candidate matched the PDF name, client or reference. Check the original PDF and search manually.");
        for (const conflict of searchResult.cards.filter(item => item.idMatch && item.nameConflict)) remarks.push(cardConflictMessage(entry, conflict));
        if (!searchResult.autoSelected) remarks.push("Job Card suggestion needs_review: confirm the original PDF, ERP name/client and FY before matching.");
        if (card.closed) remarks.push(`JC ${card.jobCardNumber} (${card.financialYear}) is closed.`);
        jobNameMatchScore = Math.round(card.score * 100);
        matchedBy = card.idMatch ? "job-number" : "job-name";
        jobCardNumber = card.jobCardNumber;
        jobCardKey = card.cardKey;
        jobNumberMatchRequired = jobNumberMatch({ ...entry, jobNumber: inferredJobNumber }, card);
        if (jobNumberMatchRequired) remarks.push(`PDF Job No. ${inferredJobNumber} matches ERP; explicitly resolve the job-number flag in individual review.`);
        if (!operationsCache.has(jobCardKey)) {
          const result = await pdfErpMasterRequest(`/api/schedule/operations?status=all&jobCardNumber=${jobCardNumber}`);
          if (result.code !== 200 || !Array.isArray(result.body)) throw erpError(result, "ERP operations read");
          operationsCache.set(jobCardKey, mapCandidates(scopeCardOperations(result.body, card, searchResult.cards.filter(item => item.jobCardNumber === jobCardNumber)), []).operations);
        }
        const operations = operationsCache.get(jobCardKey);
        const availability = operationAvailability(operations, { ...entry, ...skills });
        resolutionState = availability.state;
        if (availability.message) remarks.push(availability.message);
        if (productionDateNeedsConfirmation(entry)) remarks.push(`PDF date ${entry.dateSourceText || entry.workDate} needs confirmation: outside the recent date window or day/month ambiguous.`);
        machine = chooseMachine(machines, matchingMachineName(entry), skills.machineAliases, "", skills.learnedMachineAliases);
        if (!machine && /print/i.test(String(entry.processType || ""))) remarks.push(`HEADER_MACHINE_UNRESOLVED: PDF header “${entry.rawHeaderText || "not read"}”; ERP machine options: ${machines.map((item) => `${item.name} (#${item.id})`).join(", ")}.`);
        operationMatch = !entry.processType ? null : rankOperationCandidates(operations, {
          ...entry, machineId: machine?.id, filename: entry.fileName, operationAliases: skills.operationAliases,
          learnedOperationAliases: skills.learnedOperationAliases,
        });
        const missingSuggestion = sourceOperationMissing(entry) ? suggestMissingSourceOperation(operations, { ...entry, ...skills, jobCardNumber }, machine) : null;
        operation = availability.state === "operation_not_in_erp" ? null : missingSuggestion?.operation || operationMatch?.autoSelected || null;
        if (missingSuggestion) remarks.push(`Auto operation suggestion: ${missingSuggestion.reason}. Reviewer confirmation required.`);
        if (sourceOperationMissing(entry)) remarks.push(skills.inferredOperation?.note || "Operation missing on source PDF. No reliable same-job/sequence history; reviewer must enter or select and confirm the ERP operation.");
        machine ||= suggestProductionMachine(machines, entry, operations, skills).machine;
        const sameProcess = operations.filter((item) => processFamily(item.operationName, skills.operationAliases) === processFamily(entry.processType, skills.operationAliases));
        if (!entry.reference && sameProcess.length > 1 && !operationMatch?.autoSelected) remarks.push("The reference is missing and multiple ERP operations are available.");
        const candidate = {
          ...entry,
          jobNumber: inferredJobNumber,
          shift: entry.shift || headerShift(entry.rawText),
          jobCardNumber,
          selectedOperationId: operation?.operationId || null,
          actualMachineId: machine?.id || null,
        };
        remarks.push(...validateMatch(candidate, operation, machine, skills, machines));
        const cautions = matchWarnings(candidate, operation, operations, skills);
        if (!operation && availability.state !== "operation_not_in_erp" && operationMatch?.suggestions.length) remarks.push(`PDF process “${entry.processType || "missing"}” needs operation review. ERP suggestions: ${operationMatch.suggestions.map((item) => `${item.operation.operationName} (${Math.round(item.score * 100)}%)`).join(", ")}.`);
        if (operation && machine) {
          const prior = submittedDates.get(comparisonKey(candidate)) || [];
          const sameDocument = prior.find((row) => String(row._id) !== String(entry._id) && submissionKey(row) === submissionKey(candidate));
          if (sameDocument) remarks.push(duplicateMessage(sameDocument, candidate));
        }
        if (remarks.length) {
          state = resolutionState === "operation_not_in_erp" ? "operation_not_in_erp" : "REVIEW_REQUIRED";
          review += 1;
        } else if (cautions.length) {
          state = "WARNING";
          remarks.push(...cautions);
          warning += 1;
        } else {
          state = "READY";
          remarks.push("Job Card, operation, machine, date and quantity auto-check passed. Final human review required.");
          ready += 1;
        }
      } catch (error) {
        remarks.push(String(error.message || error));
        review += 1;
      }
      if (resolutionState === "operation_not_in_erp") state = resolutionState;
      await db.collection("entries").updateOne({ _id: entry._id, status: "PENDING_REVIEW", attemptId: { $exists: false } }, { $set: {
        shift: entry.shift, shiftDefaultedToDay: entry.shiftDefaultedToDay, shiftNote: entry.shiftNote,
        ...(inferredJobNumber && inferredJobNumber !== entry.jobNumber ? { jobNumber: inferredJobNumber, jobNumberSource: "deterministic-raw-text" } : {}),
        ...(!entry.shift && headerShift(entry.rawText) ? { shift: headerShift(entry.rawText) } : {}),
        autoReadiness: {
          state, version: READINESS_VERSION, resolutionState, jobCardState,
          candidateCount,
          candidates,
          suggestedJobCardKey: jobCardKey,
          machineSource: machine ? (entry.sourceMachineName ? rankMachineCandidates(machines, entry.sourceMachineName, skills).suggestions[0]?.reason === "Saved reviewer correction" ? "learned" : "header alias" : "unique") : null,
          remarks: [...new Set(remarks)],
          checkedAt: new Date(),
          suggestedJobCardNumber: jobCardNumber,
          suggestedOperationId: operation?.operationId || null,
          operationSuggestions: operationMatch?.suggestions.map((item) => ({ operationId: item.operation.operationId, name: item.operation.operationName, score: Math.round(item.score * 100) })) || [],
          suggestedMachineId: machine?.id || null,
          jobNameMatchScore,
          matchedBy, jobNumberMatchRequired, inferredOperation: skills.inferredOperation || null,
          matchReason: missingSourceIdentity({ ...entry, jobNumber: inferredJobNumber }) ? "missing_source_identity" : matchedBy || "manual_review_required",
        },
        updatedAt: new Date(),
      } });
    }

    const remaining = await db.collection("entries").countDocuments(pendingFilter);
    return Response.json({
      checked: entries.length,
      ready,
      warning,
      review,
      remaining,
      message: `ERP readiness batch: ${entries.length} checked, ${remaining} remaining.`,
    });
  } catch (error) { return errorResponse(error, 400); }
}
