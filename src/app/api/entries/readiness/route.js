import { database } from "@/lib/mongodb";
import { erpError, requireErpSession } from "@/lib/erp";
import { mapCandidates, matchWarnings, validateMatch } from "@/lib/erp-mapping";
import { chooseMachine, jobNumberFromText, processFamily } from "@/lib/production-auto-match";
import { rankOperationCandidates } from "@/lib/operation-matcher.mjs";
import { headerShift, rankMachineCandidates, suggestProductionMachine } from "@/lib/machine-matcher.mjs";
import { discoverJobCards, publicJobCard, cardConflictMessage, operationAvailability, scopeCardOperations } from "@/lib/job-card-match.mjs";
import { productionDateNeedsConfirmation } from "@/lib/production-date.mjs";
import { errorResponse } from "@/lib/http";
import { getWorkspaceSkills } from "@/lib/workspace-skills";
import { pdfErpMasterRequest } from "@/lib/pdf-erp-cache";

export const runtime = "nodejs";
export const maxDuration = 300;

const comparisonKey = (entry) => [entry.jobCardNumber, entry.selectedOperationId, entry.actualMachineId].map(String).join("|");
const submissionKey = (entry) => `${comparisonKey(entry)}|${entry.workDate}`;

export async function POST() {
  try {
    await requireErpSession();
    const db = await database();
    const skills = await getWorkspaceSkills();
    const pendingFilter = {
      status: "PENDING_REVIEW",
      attemptId: { $exists: false },
      "autoReadiness.version": { $ne: 8 },
    };
    const entries = await db.collection("entries").find(pendingFilter).sort({ createdAt: -1 }).limit(40).toArray();
    if (!entries.length) return Response.json({ message: "Readiness checks are complete for all pending rows.", checked: 0, remaining: 0 });

    const machinesResult = await pdfErpMasterRequest("/api/schedule/machines");
    if (machinesResult.code !== 200 || !Array.isArray(machinesResult.body)) throw erpError(machinesResult, "ERP machines read");
    const machines = mapCandidates([], machinesResult.body).machines;
    const submitted = await db.collection("entries").find({
      status: { $in: ["MATCHED", "SENDING", "VERIFICATION_REQUIRED", "SAVED"] },
      selectedOperationId: { $exists: true },
      actualMachineId: { $exists: true },
    }).toArray();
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

    for (const entry of entries) {
      const remarks = [];
      let state = "REVIEW_REQUIRED";
      let jobCardNumber = null;
      let jobNameMatchScore = null;
      let matchedBy = null;
      let operation = null;
      let operationMatch = null;
      let machine = chooseMachine(machines, entry.sourceMachineName, skills.machineAliases, "", skills.learnedMachineAliases);
      let candidates = [];
      let jobCardKey = null;
      let resolutionState = "needs_review";
      let jobCardState = "needs_review";
      const inferredJobNumber = jobNumberFromText(entry.rawText) || entry.jobNumber || jobNumberFromText(entry.sourceRow);
      try {
        const jobNameLookup = String(entry.jobNameSearch || entry.jobName || "").trim();
        const lookup = inferredJobNumber || jobNameLookup;
        if (!lookup) throw new Error("Both the PDF Job No. and a readable Job Name are missing. Select a Job Card manually.");
        const jobKey = JSON.stringify([inferredJobNumber, entry.jobName, entry.jobNameSearch, entry.clientName, entry.reference, entry.processType]);
        if (!cardsCache.has(jobKey)) cardsCache.set(jobKey, await discoverJobCards({ ...entry, ...skills, jobNumber: inferredJobNumber }, pdfErpMasterRequest));
        const searchResult = cardsCache.get(jobKey);
        candidates = searchResult.cards.map(publicJobCard);
        jobCardState = searchResult.needsReview ? "needs_review" : "suggested";
        const card = searchResult.suggested;
        if (!card) throw new Error("No ERP candidate matched the PDF name, client or reference. Check the original PDF and search manually.");
        for (const conflict of searchResult.cards.filter(item => item.idMatch && item.nameConflict)) remarks.push(cardConflictMessage(entry, conflict));
        if (!searchResult.autoSelected) remarks.push("Job Card suggestion needs_review: confirm the original PDF, ERP name/client and FY before matching.");
        if (card.closed) remarks.push(`JC ${card.jobCardNumber} (${card.financialYear}) is closed.`);
        jobNameMatchScore = Math.round(card.score * 100);
        matchedBy = card.idMatch ? "job-number" : "job-name";
        jobCardNumber = card.jobCardNumber;
        jobCardKey = card.cardKey;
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
        machine = chooseMachine(machines, entry.sourceMachineName, skills.machineAliases, "", skills.learnedMachineAliases);
        if (!machine && /print/i.test(String(entry.processType || ""))) remarks.push(`HEADER_MACHINE_UNRESOLVED: PDF header “${entry.rawHeaderText || "not read"}”; ERP machine options: ${machines.map((item) => `${item.name} (#${item.id})`).join(", ")}.`);
        operationMatch = rankOperationCandidates(operations, {
          ...entry, machineId: machine?.id, filename: entry.fileName, operationAliases: skills.operationAliases,
          learnedOperationAliases: skills.learnedOperationAliases,
        });
        operation = availability.state === "operation_not_in_erp" ? null : operationMatch.autoSelected || (!entry.processType && operations.length === 1 ? operations[0] : null);
        machine ||= suggestProductionMachine(machines, entry, operations, skills).machine;
        const sameProcess = operations.filter((item) => processFamily(item.operationName, skills.operationAliases) === processFamily(entry.processType, skills.operationAliases));
        if (!entry.reference && sameProcess.length > 1) remarks.push("The reference is missing and multiple ERP operations are available.");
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
          const sameDocument = prior.find((row) => String(row.fileId) !== String(entry.fileId) && submissionKey(row) === submissionKey(candidate));
          if (sameDocument) remarks.push("This same document has already been submitted for this date, machine, operation and job.");
          const otherDate = prior.find((row) => row.workDate && row.workDate !== candidate.workDate);
          if (otherDate) cautions.push(`The same job, machine, and operation were also entered on ${otherDate.workDate}.`);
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
        ...(inferredJobNumber && inferredJobNumber !== entry.jobNumber ? { jobNumber: inferredJobNumber, jobNumberSource: "deterministic-raw-text" } : {}),
        ...(!entry.shift && headerShift(entry.rawText) ? { shift: headerShift(entry.rawText) } : {}),
        autoReadiness: {
          state, version: 8, resolutionState, jobCardState,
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
          matchedBy,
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
