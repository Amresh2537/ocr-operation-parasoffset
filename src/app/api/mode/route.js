import { z } from "zod";
import { erpSession } from "@/lib/erp";
import { APP_MODES, canAccessWorkspace, setSelectedMode } from "@/lib/mode";

const bodySchema = z.object({ mode: z.enum(Object.values(APP_MODES)) });

export async function POST(request) {
  const session = await erpSession();
  if (!session) return Response.json({ error: "Paras ERP login required." }, { status: 401 });
  try {
    const { mode } = bodySchema.parse(await request.json());
    if (!(await canAccessWorkspace(mode, session))) return Response.json({ error: "You do not have access to this workspace. Contact an administrator." }, { status: 403 });
    await setSelectedMode(mode);
    return Response.json({ mode });
  }
  catch (error) { return Response.json({ error: error.message || "Invalid mode." }, { status: 400 }); }
}
