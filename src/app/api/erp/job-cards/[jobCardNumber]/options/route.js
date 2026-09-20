import { erpError, erpRequest } from "@/lib/erp";
import { cardField, mapCandidates, validId } from "@/lib/erp-mapping";
import { errorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request, { params }) {
  try {
    const { jobCardNumber } = await params;
    if (!validId(jobCardNumber)) throw new Error("Select a valid ERP Job Card.");
    const jc = Number(jobCardNumber);
    const [operations, machines, cards] = await Promise.all([
      erpRequest("GET", `/api/schedule/operations?status=all&jobCardNumber=${jc}`),
      erpRequest("GET", "/api/schedule/machines"),
      erpRequest("GET", `/api/job-cards?search=${encodeURIComponent(String(jc))}`),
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
