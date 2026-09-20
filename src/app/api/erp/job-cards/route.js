import { erpError, erpRequest } from "@/lib/erp";
import { cardField, validId } from "@/lib/erp-mapping";
import { errorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    const search = new URL(request.url).searchParams.get("search")?.trim() || "";
    if (search.length < 2 || search.length > 100) throw new Error("Enter a PDF Job No. or ERP Job Card No.");
    const result = await erpRequest("GET", `/api/job-cards?search=${encodeURIComponent(search)}`);
    if (result.code !== 200 || !Array.isArray(result.body)) throw erpError(result, "ERP job-card search");
    const cards = result.body.filter((item) => item && validId(cardField(item, ["jobCardNumber", "jobCardNo", "id"]))).slice(0, 50).map((item) => ({
      jobCardNumber: Number(cardField(item, ["jobCardNumber", "jobCardNo", "id"])),
      jobNumber: String(cardField(item, ["jobNumber", "jobNo", "productionJobNumber"])),
      clientName: String(cardField(item, ["clientName", "client", "customerName"])),
      jobName: String(cardField(item, ["jobName", "name", "title"])),
      poNumber: String(cardField(item, ["poNumber", "po", "purchaseOrder"])),
      status: String(cardField(item, ["status"])),
    }));
    return Response.json({ cards });
  } catch (error) { return errorResponse(error, 400); }
}
