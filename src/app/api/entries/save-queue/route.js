import { resolveSavedUserRows } from "@/lib/saved-user-display.mjs";
import { after } from 'next/server';
import { z } from 'zod';
import { ObjectId } from 'mongodb';
import { database } from '@/lib/mongodb';
import { requireErpSession } from '@/lib/erp';
import { createSaveQueue } from '@/lib/save-queue.mjs';
import { saveApprovedEntry, pdfWriteMode, recordSkippedSave } from '@/lib/pdf-save';
import { liveModeEnabled, LIVE_MODE_OFF } from '@/lib/write-mode.mjs';
import { errorResponse } from '@/lib/http';

export const runtime = 'nodejs';
export const maxDuration = 300;
const schema = z.object({
  directSave: z.boolean().default(false),
  action: z.enum(['enqueue', 'resume']).default('enqueue'),
  ids: z.array(z.string().refine(id => ObjectId.isValid(id))).max(200).default([]),
  warningConfirmationToken: z.string().max(128).optional(),
  resolutionInputs: z.array(z.object({ code: z.string().max(2000), remark: z.string().trim().max(1000).default(''), confirmed: z.boolean(), override: z.boolean().optional(), action: z.string().max(40).optional() })).max(100).default([]),
  resolutionRemark: z.string().trim().max(1000).optional(),
  overQuantityOverride: z.boolean().default(false),
});
async function queueForSession({ snapshotOnly = false } = {}) {
  const session = await requireErpSession();
  const db = await database(snapshotOnly ? { ensureIndexes: false, interactive: true } : undefined);
  return createSaveQueue({ db, actor: session.user.userId,
    resolveNames: rows => resolveSavedUserRows(rows, { db, sessionUser: session.user }),
    save: (id, options) => saveApprovedEntry(id, { ...options, authenticatedSession: session }),
    recordSkipped: (id, failure) => recordSkippedSave(db, id, { ...failure, actor: String(session.user.userId) }),
  });
}
export async function POST(request) {
  try {
    if (!liveModeEnabled(pdfWriteMode())) throw new Error(LIVE_MODE_OFF);
    const input = schema.parse(await request.json());
    if (input.action === 'enqueue' && (!input.ids.length || new Set(input.ids).size !== input.ids.length)) throw new Error('Select distinct approved rows.');
    if (input.ids.length > 1 && (input.warningConfirmationToken || input.overQuantityOverride || input.resolutionInputs.length)) throw new Error('Quantity/warning confirmations must be submitted for one row at a time.');
    const queue = await queueForSession();
    const result = input.action === 'enqueue' ? await queue.enqueue(input.ids, { directSave: input.directSave, warningConfirmationToken: input.warningConfirmationToken, overQuantityOverride: input.overQuantityOverride, resolutionRemark: input.resolutionRemark, resolutionInputs: input.resolutionInputs }) : { message: 'Durable save queue resumed.' };
    after(async () => {
      try { await queue.drain(); }
      catch { console.error('[production-save-queue] Worker interrupted; durable status will be reconciled on resume.'); }
    });
    return Response.json(result, { status: 202 });
  } catch (error) { return errorResponse(error, 400); }
}
export async function GET() {
  try { return Response.json(await (await queueForSession({ snapshotOnly: true })).snapshot()); }
  catch (error) { return errorResponse(error, 400); }
}
