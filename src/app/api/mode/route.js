import { z } from "zod";
import { hasErpSession } from "@/lib/erp";
import { APP_MODES, canAccessDispatch, setSelectedMode } from "@/lib/mode";

const bodySchema = z.object({ mode: z.enum([APP_MODES.PDF, APP_MODES.DISPATCH]) });

export async function POST(request) {
  if (!(await hasErpSession())) return Response.json({ error: "Paras ERP login required." }, { status: 401 });
  try {
    const { mode } = bodySchema.parse(await request.json());
    if (mode === APP_MODES.DISPATCH && !(await canAccessDispatch())) return Response.json({ error: "Dispatch Reconciliation access is not configured for this ERP user." }, { status: 403 });
    await setSelectedMode(mode);
    return Response.json({ mode });
  }
  catch (error) { return Response.json({ error: error.message || "Invalid mode." }, { status: 400 }); }
}
