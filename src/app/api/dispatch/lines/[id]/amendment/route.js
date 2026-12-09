import { z } from 'zod';
import { database } from '@/lib/mongodb';
import { canAccessDispatch } from '@/lib/mode';
import { erpSession } from '@/lib/erp';
import { errorResponse } from '@/lib/http';
import { previewDispatchAmendment, approveDispatchAmendment, rejectDispatchAmendment, verifyDispatchAmendment, recheckDispatchAmendment } from '@/lib/dispatch-amendment-service';

export const runtime = 'nodejs';
export const maxDuration = 300;
export async function GET(request, { params }) {
  if (!(await canAccessDispatch())) return Response.json({ error: 'Dispatch access required.' }, { status: 403 });
  try {
    const { id } = await params;
    return Response.json(await previewDispatchAmendment(await database(), id), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return errorResponse(error); }
}
const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('approve'), version: z.number().int().nonnegative(), token: z.string().regex(/^[a-f\d]{64}$/), approved: z.literal(true), note: z.string().trim().min(1).max(1000) }),
  z.object({ action: z.literal('reject'), version: z.number().int().nonnegative(), note: z.string().trim().min(1).max(1000) }),
  z.object({ action: z.literal('verify'), version: z.number().int().nonnegative() }),
  z.object({ action: z.literal('recheck'), version: z.number().int().nonnegative() }),
]);
export async function POST(request, { params }) {
  if (!(await canAccessDispatch())) return Response.json({ error: 'Dispatch access required.' }, { status: 403 });
  try {
    const { id } = await params;
    const input = schema.parse(await request.json());
    const session = await erpSession();
    const actor = { type: 'user', userId: session?.user?.userId, phone: session?.user?.phone };
    if (!actor.userId) return Response.json({ error: 'Sign in to review changes.' }, { status: 401 });
    const db = await database();
    const action = { approve: approveDispatchAmendment, reject: rejectDispatchAmendment, verify: verifyDispatchAmendment, recheck: recheckDispatchAmendment }[input.action];
    const row = await action(db, id, input, actor);
    return Response.json({ id: String(row._id), state: row.processingState, amendmentStatus: row.amendment?.status });
  } catch (error) { return errorResponse(error, 400); }
}
