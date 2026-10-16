import { z } from 'zod';
import { saveApprovedEntry } from "@/lib/pdf-save";
import { errorResponse } from "@/lib/http";

export const runtime = "nodejs";

export async function POST(request, { params }) {
  try {
    const { id } = await params;
    const body = request.headers.get("content-type")?.includes("application/json") ? await request.json() : {};
    const warningConfirmationToken = typeof body.warningConfirmationToken === "string" ? body.warningConfirmationToken : undefined;
    const resolutionInputs = z.array(z.object({ code: z.string().max(2000), remark: z.string().trim().max(1000).default(''), confirmed: z.boolean(), override: z.boolean().optional(), action: z.string().max(40).optional() })).max(100).parse(body.resolutionInputs || []);
    return Response.json(await saveApprovedEntry(id, { warningConfirmationToken, resolutionInputs, overQuantityOverride: body.overQuantityOverride === true, resolutionRemark: typeof body.resolutionRemark === "string" ? body.resolutionRemark.slice(0, 1000) : undefined }));
  } catch (error) { return errorResponse(error, 400); }
}
