import { backgroundOperation } from '@/lib/background-operation';
import { z } from 'zod';
import { requireErpSession } from '@/lib/erp';
import { automatePlates } from '@/lib/plate-automation-service';
import { errorResponse } from '@/lib/http';

export const runtime = 'nodejs';
export const maxDuration = 300;
export async function POST(request) {
  try {
    const session = await requireErpSession();
    const input = z.object({ stage: z.enum(['scan', 'process']), link: z.string().url().max(2000).optional(), retryDownloads: z.boolean().optional() }).parse(await request.json());
    if (input.stage === 'process') {
      const deferred = await backgroundOperation(request, async () => Response.json(await automatePlates({ ...input, actor: { userId: String(session.user.userId), displayName: session.user.displayName || '' } })));
      if (deferred) return deferred;
    }
    return Response.json(await automatePlates({ ...input, actor: { userId: String(session.user.userId), displayName: session.user.displayName || '' } }));
  } catch (error) { return errorResponse(error, 400); }
}
