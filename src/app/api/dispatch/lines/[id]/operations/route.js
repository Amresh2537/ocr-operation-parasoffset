import { z } from 'zod';
import { database } from '@/lib/mongodb';
import { canAccessDispatch } from '@/lib/mode';
import { erpSession } from '@/lib/erp';
import { errorResponse } from '@/lib/http';
import { getInvoiceOperations, saveInvoiceOperations } from '@/lib/dispatch-invoice-operations';

export const runtime = 'nodejs';
export const maxDuration = 60;
const schema = z.object({ token: z.string().regex(/^[a-f\d]{64}$/), note: z.string().trim().max(1000).default(''),
  roles: z.array(z.object({ lineId: z.string().regex(/^[a-f\d]{24}$/), role: z.enum(['physical_item', 'charge_only']) }).strict()).max(200).default([]),
  allocations: z.array(z.object({ chargeId: z.string().regex(/^[a-f\d]{24}$/),
    shares: z.array(z.object({ lineId: z.string().regex(/^[a-f\d]{24}$/), amount: z.string().regex(/^\d+(?:\.\d{1,2})?$/) }).strict()).min(1).max(100),
  }).strict()).max(200),
}).strict();

export async function GET(request, { params }) {
  if (!(await canAccessDispatch())) return Response.json({ error: 'Dispatch access required.' }, { status: 403 });
  try {
    const { id } = await params;
    return Response.json(await getInvoiceOperations(await database({ ensureIndexes: false, interactive: true }), id),
      { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return errorResponse(error); }
}

export async function POST(request, { params }) {
  if (!(await canAccessDispatch())) return Response.json({ error: 'Dispatch access required.' }, { status: 403 });
  try {
    const session = await erpSession();
    if (!session?.user?.userId) return Response.json({ error: 'Sign in to allocate invoice charges.' }, { status: 401 });
    const input = schema.parse(await request.json()), { id } = await params;
    return Response.json(await saveInvoiceOperations(await database(), id, input, { type: 'user', userId: session.user.userId }));
  } catch (error) { return errorResponse(error, 400); }
}
