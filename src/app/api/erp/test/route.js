import { erpBaseUrl, erpError, erpRequest } from "@/lib/erp";
import { errorResponse } from "@/lib/http";
import { readPdfMachineCatalog } from '@/lib/pdf-machine-catalog.mjs';

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const result = await readPdfMachineCatalog(path => erpRequest("GET", path));
    if (result.code !== 200 || !Array.isArray(result.body)) throw erpError(result, "ERP machine read");
    return Response.json({ message: `ERP connected. ${result.body.length} machines available.`, baseUrl: erpBaseUrl(), machineCount: result.body.length });
  } catch (error) { return errorResponse(error, 400); }
}
