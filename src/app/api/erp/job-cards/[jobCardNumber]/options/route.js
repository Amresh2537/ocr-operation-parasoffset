import { erpError } from "@/lib/erp";
import { cardField, mapCandidates, validId } from "@/lib/erp-mapping";
import { errorResponse } from "@/lib/http";
import { pdfErpMasterRequest } from "@/lib/pdf-erp-cache";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request, { params }) {
  try {
    const { jobCardNumber } = await params;
    if (!validId(jobCardNumber)) throw new Error("Select a valid ERP Job Card.");
    const jc = Number(jobCardNumber);
    const [operations, machines, cards] = await Promise.all([
      pdfErpMasterRequest(`/api/schedule/operations?status=all&jobCardNumber=${jc}`),
      pdfErpMasterRequest("/api/schedule/machines"),
      pdfErpMasterRequest(`/api/job-cards?search=${encodeURIComponent(String(jc))}`),
    ]);
    if (operations.code !== 200 || !Array.isArray(operations.body)) throw erpError(operations, "ERP operations read");
    if (machines.code !== 200 || !Array.isArray(machines.body)) throw erpError(machines, "ERP machines read");
    const card = cards.code === 200 && Array.isArray(cards.body)
      ? cards.body.find((item) => String(cardField(item, ["jobCardNumber", "jobCardNo", "id"])) === String(jc))
      : null;
    const mapped = mapCandidates(operations.body, machines.body);
    return Response.json({
      ...mapped,
      card: {
        jobCardNumber: jc,
        jobNumber: String(cardField(card, ["jobNumber", "jobNo", "productionJobNumber"])),
        clientName: String(cardField(card, ["clientName", "client", "customerName"])),
        jobName: String(cardField(card, ["jobName", "name", "title"])),
      },
    });
  } catch (error) { return errorResponse(error, 400); }
}
