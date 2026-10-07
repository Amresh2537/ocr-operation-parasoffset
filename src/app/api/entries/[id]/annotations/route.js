import { ObjectId } from 'mongodb';
import { z } from 'zod';
import { database } from '@/lib/mongodb';
import { requireErpSession } from '@/lib/erp';
import { userNameForAudit } from '@/lib/saved-user-display.mjs';
import { updateRowAnnotation } from '@/lib/row-annotations.mjs';
import { errorResponse } from '@/lib/http';
export const runtime = 'nodejs';
const schema = z.object({ remark: z.string().trim().min(8).max(1000), jobNumber: z.number().int().positive().optional(), issueCode: z.string().max(2000).optional() });
export async function PATCH(request, { params }) {
  try {
    const session = await requireErpSession();
    const { id } = await params;
    if (!ObjectId.isValid(id)) throw new Error('Invalid row.');
    const input = schema.parse(await request.json());
    const db = await database();
    return Response.json(await updateRowAnnotation({ entries: db.collection('entries'), id: new ObjectId(id), actor: { id: session.user.userId, name: await userNameForAudit(db, session.user) }, ...input }));
  } catch (error) { return errorResponse(error, 400); }
}
