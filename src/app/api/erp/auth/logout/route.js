import { clearErpSession } from "@/lib/erp";
import { clearSelectedMode } from "@/lib/mode";

export const runtime = "nodejs";

export async function POST() {
  await clearErpSession();
  await clearSelectedMode();
  return Response.json({ message: "Signed out of Paras Offset ERP." }, { headers: { "Cache-Control": "no-store" } });
}
