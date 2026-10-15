import { requireErpSession } from '@/lib/erp';
import { workspaceAccess } from '@/lib/workspace-access.mjs';
import { errorResponse } from '@/lib/http';
export const dynamic = 'force-dynamic';
export async function GET() {
  try { return Response.json(await workspaceAccess(await requireErpSession()), { headers: { 'Cache-Control': 'no-store' } }); }
  catch (error) { return errorResponse(error, 503); }
}
