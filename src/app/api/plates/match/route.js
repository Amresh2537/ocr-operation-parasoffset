import { backgroundOperation } from '@/lib/background-operation';
import { requireErpSession } from '@/lib/erp';
import { matchPlateRows } from '@/lib/plate-matching';
import { z } from 'zod';
import { plateRowSchema } from '@/lib/plate-rules.mjs';
import { errorResponse } from '@/lib/http';
export const runtime = 'nodejs';
export const maxDuration = 300;
export async function POST(request) {
  try {
    await requireErpSession();
    const body = await request.json();
    const retryAi = z.boolean().optional().parse(body.retryAi) || false;
    const batch = Array.isArray(body.rows);
    const rows = batch ? z.array(plateRowSchema).min(1).max(100).parse(body.rows) : [plateRowSchema.parse(body)];
    const execute = async () => {
      const matches = await matchPlateRows(rows, { retryAi });
      return Response.json(batch ? { matches } : matches[0]);
    };
    const deferred = await backgroundOperation(request, execute);
    return deferred || await execute();
  } catch (error) { return errorResponse(error, 400); }
}
