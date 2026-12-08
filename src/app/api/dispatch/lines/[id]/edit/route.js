import { z } from 'zod';
import { database } from '@/lib/mongodb';
import { canAccessDispatch } from '@/lib/mode';
import { erpSession } from '@/lib/erp';
import { errorResponse } from '@/lib/http';
import { previewDispatchEntryEdit, saveDispatchEntryEdit } from '@/lib/dispatch-entry-edit';

export const runtime = 'nodejs';
export const maxDuration = 300;
const values = z.object({ jobCardNo: z.string().trim().regex(/^\d{1,10}$/), serialReference: z.string().trim().regex(/^\d{1,10}$/) }).strict();
const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('preview'), version: z.number().int().nonnegative(), values }),
  z.object({ action: z.literal('save'), version: z.number().int().nonnegative(), values, token: z.string().regex(/^[a-f0-9]{64}$/), approved: z.literal(true), note: z.string().trim().min(1).max(1000) }),
  z.object({ action: z.literal('verify'), version: z.number().int().nonnegative() }),
]);
export async function POST(request, { params }) {
  if (!(await canAccessDispatch())) return Response.json({ error: 'Dispatch access required.' }, { status: 403 });
  try {
    const session = await erpSession();
    if (!session?.user?.userId) return Response.json({ error: 'ERP login required.' }, { status: 401 });
    const input = schema.parse(await request.json());
    const { id } = await params;
    const db = await database();
    const actor = { type: 'user', userId: session.user.userId, ...(session.user.displayName ? { displayName: session.user.displayName } : {}) };
    const result = input.action === 'preview' ? await previewDispatchEntryEdit(db, id, input) : await saveDispatchEntryEdit(db, id, input, actor);
    return Response.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return errorResponse(error, 400); }
}
