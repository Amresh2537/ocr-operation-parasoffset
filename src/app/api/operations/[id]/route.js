import { requireErpSession } from '@/lib/erp';
import { operationSnapshot } from '@/lib/background-operation';
import { errorResponse } from '@/lib/http';
import { workspaceAccess } from '@/lib/workspace-access.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(_request, { params }) {
  try {
    const session = await requireErpSession();
    const { id } = await params;
    if (!/^[a-f0-9-]{36}$/i.test(id)) return Response.json({ error: 'Invalid operation.' }, { status: 400 });
    return await operationSnapshot(id, session.user.userId, await workspaceAccess(session));
  } catch (error) { return errorResponse(error); }
}
