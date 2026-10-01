import { database } from "@/lib/mongodb";
import { erpError, requireErpSession } from "@/lib/erp";
import { cardField, mapCandidates, matchWarnings, validateMatch } from "@/lib/erp-mapping";
import { chooseMachine, jobNumberFromText, processFamily, rankJobCardsByName } from "@/lib/production-auto-match";
import { rankOperationCandidates } from "@/lib/operation-matcher.mjs";
import { headerShift } from "@/lib/machine-matcher.mjs";
import { searchErpJobCardsByName } from "@/lib/erp-job-search";
import { errorResponse } from "@/lib/http";
import { getWorkspaceSkills } from "@/lib/workspace-skills";
import { pdfErpMasterRequest } from "@/lib/pdf-erp-cache";

export const runtime = "nodejs";
export const maxDuration = 300;

function findCard(cards, jobNumber) {
  const exactJob = cards.filter((card) => String(cardField(card, ["jobNumber", "jobNo", "productionJobNumber"])) === String(jobNumber));
  if (exactJob.length === 1) return exactJob[0];
  if (exactJob.length > 1) return null;
  const exactCard = cards.filter((card) => String(cardField(card, ["jobCardNumber", "jobCardNo", "id"])) === String(jobNumber));
  return exactCard.length === 1 ? exactCard[0] : null;
}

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
      "autoReadiness.checkedAt": { $exists: false },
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
      let machine = null;
      const inferredJobNumber = jobNumberFromText(entry.rawText) || entry.jobNumber || jobNumberFromText(entry.sourceRow);
      try {
        const jobNameLookup = String(entry.jobNameSearch || entry.jobName || "").trim();
        const lookup = inferredJobNumber || jobNameLookup;
        if (!lookup) throw new Error("Both the PDF Job No. and a readable Job Name are missing. Select a Job Card manually.");
        const jobKey = `${inferredJobNumber ? "number" : "name"}:${lookup}`;
        if (!cardsCache.has(jobKey)) {
          if (inferredJobNumber) {
            const result = await pdfErpMasterRequest(`/api/job-cards?search=${encodeURIComponent(String(lookup))}`);
            if (result.code !== 200 || !Array.isArray(result.body)) throw erpError(result, "ERP Job Card search");
            cardsCache.set(jobKey, { cards: result.body, terms: [String(lookup)] });
          } else {
            cardsCache.set(jobKey, await searchErpJobCardsByName({ jobName: entry.jobName, jobNameSearch: entry.jobNameSearch, workDate: entry.workDate }));
          }
        }
        const searchResult = cardsCache.get(jobKey);
        let card = inferredJobNumber ? findCard(searchResult.cards, inferredJobNumber) : null;
        if (!inferredJobNumber) {
          const closest = rankJobCardsByName(searchResult.cards, {
            jobName: entry.jobName,
            jobNameSearch: entry.jobNameSearch,
            clientName: entry.clientName,
          })[0];
          card = closest?.nameScore >= 0.35 ? closest.card : null;
          jobNameMatchScore = closest ? Math.round(closest.score * 100) : null;
          if (card) remarks.push(`The PDF Job No. is missing. The backend compared ERP candidates using ${searchResult.terms.join(", ")} and suggested the closest Job Card (${jobNameMatchScore}% text match); human confirmation is required.`);
        }
        if (!card) throw new Error(inferredJobNumber ? `PDF Job No. ${inferredJobNumber}; ERP returned ${searchResult.cards.length ? searchResult.cards.map((item) => `JC ${cardField(item, ["jobCardNumber", "jobCardNo", "id"])} / Job ${cardField(item, ["jobNumber", "jobNo", "productionJobNumber"]) || "?"}`).slice(0, 5).join(", ") : "no Job Cards"}. Select the exact Job No. manually.` : "No unique, strong ERP Job Card match was found from the Job Name. Select one manually.");
        matchedBy = inferredJobNumber ? "job-number" : "job-name";
        jobCardNumber = Number(cardField(card, ["jobCardNumber", "jobCardNo", "id"]));
        if (!operationsCache.has(jobCardNumber)) {
          const result = await pdfErpMasterRequest(`/api/schedule/operations?status=all&jobCardNumber=${jobCardNumber}`);
          if (result.code !== 200 || !Array.isArray(result.body)) throw erpError(result, "ERP operations read");
          operationsCache.set(jobCardNumber, mapCandidates(result.body, []).operations);
        }
        const operations = operationsCache.get(jobCardNumber);
        machine = chooseMachine(machines, entry.sourceMachineName, skills.machineAliases, "", skills.learnedMachineAliases);
        if (!machine && /print/i.test(String(entry.processType || ""))) remarks.push(`HEADER_MACHINE_UNRESOLVED: PDF header “${entry.rawHeaderText || "not read"}”; ERP machine options: ${machines.map((item) => `${item.name} (#${item.id})`).join(", ")}.`);
        operationMatch = rankOperationCandidates(operations, {
          ...entry, machineId: machine?.id, filename: entry.fileName, operationAliases: skills.operationAliases,
          learnedOperationAliases: skills.learnedOperationAliases,
        });
        operation = operationMatch.autoSelected || (!entry.processType && operations.length === 1 ? operations[0] : null);
        machine ||= chooseMachine(machines, entry.sourceMachineName, skills.machineAliases, operation?.machineName, skills.learnedMachineAliases);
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
        if (!operation && operationMatch?.suggestions.length) remarks.push(`PDF process “${entry.processType || "missing"}” needs operation review. ERP suggestions: ${operationMatch.suggestions.map((item) => `${item.operation.operationName} (${Math.round(item.score * 100)}%)`).join(", ")}.`);
        if (operation && machine) {
          const prior = submittedDates.get(comparisonKey(candidate)) || [];
          const sameDocument = prior.find((row) => String(row.fileId) !== String(entry.fileId) && submissionKey(row) === submissionKey(candidate));
          if (sameDocument) remarks.push("This same document has already been submitted for this date, machine, operation and job.");
          const otherDate = prior.find((row) => row.workDate && row.workDate !== candidate.workDate);
          if (otherDate) cautions.push(`The same job, machine, and operation were also entered on ${otherDate.workDate}.`);
        }
        if (remarks.length) {
          state = "REVIEW_REQUIRED";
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
      await db.collection("entries").updateOne({ _id: entry._id, status: "PENDING_REVIEW" }, { $set: {
        ...(inferredJobNumber && inferredJobNumber !== entry.jobNumber ? { jobNumber: inferredJobNumber, jobNumberSource: "deterministic-raw-text" } : {}),
        ...(!entry.shift && headerShift(entry.rawText) ? { shift: headerShift(entry.rawText) } : {}),
        autoReadiness: {
          state,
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
