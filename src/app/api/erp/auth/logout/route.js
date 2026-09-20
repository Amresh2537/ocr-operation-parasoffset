import { clearErpSession } from "@/lib/erp";

export const runtime = "nodejs";

export async function POST() {
  await clearErpSession();
  return Response.json({ message: "Paras Offset ERP se logout ho gaya." });
}
