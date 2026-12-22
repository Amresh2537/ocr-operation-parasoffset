import { eligibleMachines, isManualLamination } from "@/lib/production-policy.mjs";
import { uniqueJobCards, selectCardVersion, scopeCardOperations, publicJobCard } from "@/lib/job-card-match.mjs";
import { erpError } from "@/lib/erp";
import { mapCandidates, validId } from "@/lib/erp-mapping";
import { errorResponse } from "@/lib/http";
import { pdfErpMasterRequest } from "@/lib/pdf-erp-cache";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request, { params }) {
  try {
    const { jobCardNumber } = await params;
    if (!validId(jobCardNumber)) throw new Error("Select a valid ERP Job Card.");
    const jc = Number(jobCardNumber);
    const includeMachines = new URL(request.url).searchParams.get('includeMachines') !== '0';
    const [operations, machines, cards] = await Promise.all([
      pdfErpMasterRequest(`/api/schedule/operations?status=all&jobCardNumber=${jc}`),
      includeMachines ? pdfErpMasterRequest("/api/schedule/machines") : Promise.resolve({ code: 200, body: [] }),
      pdfErpMasterRequest(`/api/job-cards?search=${encodeURIComponent(String(jc))}`),
    ]);
    if (operations.code !== 200 || !Array.isArray(operations.body)) throw erpError(operations, "ERP operations read");
    if (machines.code !== 200 || !Array.isArray(machines.body)) throw erpError(machines, "ERP machines read");
    if (cards.code !== 200 || !Array.isArray(cards.body)) throw erpError(cards, "ERP Job Card read");
    const versions = uniqueJobCards(cards.body).filter(card => card.jobCardNumber === jc);
    const card = selectCardVersion(versions, { jobCardNumber: jc, jobCardKey: new URL(request.url).searchParams.get("cardKey") });
    const mapped = mapCandidates(scopeCardOperations(operations.body, card, versions), machines.body);
    return Response.json({ ...mapped, machines: eligibleMachines(mapped.machines), operations: mapped.operations.filter(operation => !isManualLamination(operation.operationName) && !isManualLamination(operation.machineName)), card: publicJobCard(card), ...(!includeMachines ? { machinesIncluded: false } : {}) });
  } catch (error) { return errorResponse(error, 400); }
}
