import { backgroundOperation } from '@/lib/background-operation';
import { errorResponse } from '@/lib/http';
import { hasErpSession } from "@/lib/erp";
import { extractQueuedPdf } from "@/lib/extract-queued-pdf";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(request, context) {
  if (!(await hasErpSession())) return Response.json({ error: "Paras ERP login required." }, { status: 401 });
  if (request.headers.get('x-background-operation') === '1') {
    try {
      const body = await request.text();
      const detached = new Request(request.url, { method: 'POST', headers: request.headers, body });
      return await backgroundOperation(request, () => extractQueuedPdf(detached, context));
    } catch (error) { return errorResponse(error); }
  }
  return extractQueuedPdf(request, context);
}
