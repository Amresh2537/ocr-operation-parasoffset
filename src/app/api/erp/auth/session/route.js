import { erpSession } from "@/lib/erp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await erpSession();
  if (!session) return Response.json({ authenticated: false }, { status: 401, headers: { "Cache-Control": "no-store" } });
  return Response.json({
    authenticated: true,
    user: session.user,
    expiresAt: session.expiresAt,
  }, { headers: { "Cache-Control": "no-store" } });
}
