import { saveApprovedEntry } from "@/lib/pdf-save";
import { errorResponse } from "@/lib/http";

export const runtime = "nodejs";

export async function POST(_request, { params }) {
  try {
    const { id } = await params;
    return Response.json(await saveApprovedEntry(id));
  } catch (error) { return errorResponse(error, 400); }
}
