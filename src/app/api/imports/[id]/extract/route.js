import { hasErpSession } from "@/lib/erp";
import { extractQueuedPdf } from "@/lib/extract-queued-pdf";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(request, context) {
  if (!(await hasErpSession())) return Response.json({ error: "Paras ERP login required." }, { status: 401 });
  return extractQueuedPdf(request, context);
}
