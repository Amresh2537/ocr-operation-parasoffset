import { pdfErpMasterRequest } from "@/lib/pdf-erp-cache";
import { mapCandidates } from "@/lib/erp-mapping";
import { erpError } from "@/lib/erp";
import { errorResponse } from "@/lib/http";
export const runtime = "nodejs";
export async function GET() {
  try {
    const result = await pdfErpMasterRequest("/api/schedule/machines", { interactive: true });
    if (result.code !== 200 || !Array.isArray(result.body)) throw erpError(result, "ERP machines read");
    return Response.json({ machines: mapCandidates([], result.body).machines });
  } catch (error) { return errorResponse(error, 400); }
}
