import { z } from 'zod';
import { database } from '@/lib/mongodb';
import { canAccessDispatch } from '@/lib/mode';
import { erpSession } from '@/lib/erp';
import { errorResponse } from '@/lib/http';
import { evaluateDispatchLine, postDispatchLine } from '@/lib/dispatch-processing';
import { dispatchWritesEnabled } from '@/lib/dispatch-erp-client';
import { prepareReviewedInvoiceBilling } from '@/lib/dispatch-invoice-billing';
import { recheckClientRules } from '@/lib/dispatch-rule-recheck.mjs';

export const runtime = 'nodejs';
export const maxDuration = 300;

const objectId = z.string().regex(/^[a-f\d]{24}$/i);
const schema = z.object({ id: objectId, after: objectId.optional(), through: objectId.optional(),
  phase: z.enum(['deliveries', 'invoices']).optional() }).strict();

export async function POST(request) {
  if (!(await canAccessDispatch())) return Response.json({ error: 'Dispatch access required.' }, { status: 403 });
  try {
    const session = await erpSession();
    if (!session?.user?.userId) return Response.json({ error: 'ERP login required.' }, { status: 401 });
    const input = schema.parse(await request.json());
    const actor = { type: 'user', userId: session.user.userId, phone: session.user.phone,
      ...(session.user.displayName ? { displayName: session.user.displayName } : {}) };
    const db = await database();
    const result = await recheckClientRules(db, input, actor, {
      prepare: prepareReviewedInvoiceBilling, evaluate: evaluateDispatchLine,
      post: postDispatchLine, writesEnabled: dispatchWritesEnabled(),
    });
    return Response.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return errorResponse(error, 400); }
}
