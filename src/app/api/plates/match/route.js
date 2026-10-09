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
    if (Array.isArray(body.rows)) {
      const rows = z.array(plateRowSchema).min(1).max(100).parse(body.rows);
      return Response.json({ matches: await matchPlateRows(rows, { retryAi }) });
    }
    const row = plateRowSchema.parse(body);
    return Response.json((await matchPlateRows([row], { retryAi }))[0]);
  } catch (error) { return errorResponse(error, 400); }
}
