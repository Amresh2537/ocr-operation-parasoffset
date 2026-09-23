import { clearGoogleOAuthSession } from "@/lib/google-oauth";
import { isErpAdmin } from "@/lib/erp";

export const runtime = "nodejs";

export async function POST() {
  if (!(await isErpAdmin())) return Response.json({ error: "ERP admin access required." }, { status: 403 });
  await clearGoogleOAuthSession();
  return Response.json({ message: "Shared Google Drive connection removed." });
}
