import { clearErpSession } from "@/lib/erp";

export const runtime = "nodejs";

export async function POST() {
  await clearErpSession();
  return Response.json({ message: "Signed out of Paras Offset ERP." });
}
