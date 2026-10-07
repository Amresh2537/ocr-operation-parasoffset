import { after } from 'next/server';
import { z } from 'zod';
import { database } from '@/lib/mongodb';
import { requireErpSession } from '@/lib/erp';
import { createSaveQueue } from '@/lib/save-queue.mjs';
import { saveApprovedEntry, pdfWriteMode, recordSkippedSave } from '@/lib/pdf-save';
import { liveModeEnabled, LIVE_MODE_OFF } from '@/lib/write-mode.mjs';
import { enqueueConfirmedGroup } from '@/lib/erp-groups.mjs';
import { errorResponse } from '@/lib/http';
export const runtime = 'nodejs';
export const maxDuration = 300;
const schema = z.object({ key: z.string().min(1).max(2000) });
export async function POST(request) {
  try {
    const session = await requireErpSession();
    if (!liveModeEnabled(pdfWriteMode())) throw new Error(LIVE_MODE_OFF);
    const { key } = schema.parse(await request.json());
    const db = await database();
    const queue = createSaveQueue({ db, actor: session.user.userId,
      save: (id, options) => saveApprovedEntry(id, { ...options, authenticatedSession: session }),
      recordSkipped: (id, failure) => recordSkippedSave(db, id, { ...failure, actor: String(session.user.userId) }),
    });
    const result = await enqueueConfirmedGroup({ db, queue, key });
    if (result.queued) after(async () => {
      try { await queue.drain(); }
      catch { console.error('[group-save-queue] Worker interrupted; durable recovery required.'); }
    });
    return Response.json(result, { status: 202 });
  } catch (error) { return errorResponse(error, 400); }
}
