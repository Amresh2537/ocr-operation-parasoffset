import { z } from "zod";
import { erpSession, isErpAdminSession } from "@/lib/erp";
import { errorResponse } from "@/lib/http";
import { getWorkspaceSkills, saveWorkspaceSkills } from "@/lib/workspace-skills";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const skillSchema = z.object({
  readingInstructions: z.string().trim().min(20).max(6000),
  matchingInstructions: z.string().trim().min(20).max(6000),
  machineAliases: z.string().max(6000),
  operationAliases: z.string().max(6000),
});

export async function GET() {
  try {
    if (!(await erpSession())) return Response.json({ error: "Paras ERP login required." }, { status: 401 });
    return Response.json({ skills: await getWorkspaceSkills() });
  } catch (error) { return errorResponse(error); }
}

export async function POST(request) {
  try {
    const session = await erpSession();
    if (!(await isErpAdminSession(session))) return Response.json({ error: "ERP administrator access required." }, { status: 403 });
    const skills = skillSchema.parse(await request.json());
    return Response.json({ skills: await saveWorkspaceSkills(skills, session), message: "Workspace skills saved and activated." });
  } catch (error) { return errorResponse(error, 400); }
}
