import { conflictingOperationAlias } from "@/lib/confirmed-operation-policy.mjs";
import { z } from 'zod';
import { database } from '@/lib/mongodb';
import { requireErpSession } from '@/lib/erp';
import { errorResponse } from '@/lib/http';
import { ruleTypes } from '@/lib/learned-rules.mjs';

export const runtime = 'nodejs';

export async function GET() {
  try {
    await requireErpSession();
    const db = await database();
    const rules = await db.collection('learned_rules').find({}).sort({ updatedAt: -1 }).limit(1000).toArray();
    return Response.json({ rules: rules.map(({ _id, confirmationRows, ...rule }) => ({ id: String(_id), ...rule, confirmationCount: confirmationRows?.length || rule.confirmationCount || 0 })) });
  } catch (error) { return errorResponse(error); }
}

const changeSchema = z.object({ id: z.string().min(1), action: z.enum(['edit', 'disable', 'enable', 'delete']), erp_target: z.string().trim().min(1).max(300).optional() });

export async function PATCH(request) {
  try {
    const session = await requireErpSession();
    const input = changeSchema.parse(await request.json());
    const db = await database();
    const collection = db.collection('learned_rules');
    const previous = await collection.findOne({ _id: input.id });
    if (!previous || !ruleTypes.includes(previous.type)) return Response.json({ error: 'Rule not found.' }, { status: 404 });
    if (previous.type === 'operation_alias' && ['edit','enable'].includes(input.action) && conflictingOperationAlias(previous.pdf_text, input.erp_target || previous.erp_target)) throw new Error('SCODIX and SPOT UV are distinct; this alias cannot be enabled.');
    if (input.action === 'delete') await collection.deleteOne({ _id: input.id });
    else if (input.action === 'edit') {
      if (!input.erp_target) return Response.json({ error: 'ERP target is required.' }, { status: 400 });
      await collection.updateOne({ _id: input.id }, { $set: { erp_target: input.erp_target, active: true, status: 'suggested', confirmationCount: 0, confirmationRows: [], lastConfirmedBy: String(session.user.userId), lastConfirmedAt: new Date(), updatedAt: new Date() }, $inc: { revision: 1 } });
    } else await collection.updateOne({ _id: input.id }, { $set: { active: input.action === 'enable', updatedAt: new Date() }, $inc: { revision: 1 } });
    return Response.json({ ok: true });
  } catch (error) { return errorResponse(error, 400); }
}
