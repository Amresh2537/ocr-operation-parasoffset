import { after } from 'next/server';
import { z } from 'zod';
import { database } from '@/lib/mongodb';
import { requireErpSession, erpRequest } from '@/lib/erp';
import { assessCanonicalEntry } from '@/lib/erp-entry';
import { createSaveQueue } from '@/lib/save-queue.mjs';
import { saveApprovedEntry, pdfWriteMode, recordSkippedSave } from '@/lib/pdf-save';
import { liveModeEnabled, LIVE_MODE_OFF } from '@/lib/write-mode.mjs';
import { groupExcess } from '@/lib/group-excess.mjs';
import { errorResponse } from '@/lib/http';
export const runtime = 'nodejs';
export const maxDuration = 300;
const schema = z.object({ key: z.string().min(1).max(2000), action: z.enum(['preview', 'approve']), approvals: z.array(z.object({ id: z.string().min(1), token: z.string().min(1).max(128), confirmed: z.literal(true), overQuantityOverride: z.literal(true), remark: z.string().trim().min(8).max(1000) })).max(200).default([]) });
export async function POST(request) {
  try {
    const session = await requireErpSession();
    const input = schema.parse(await request.json());
    if (input.action === 'approve' && !liveModeEnabled(pdfWriteMode())) throw new Error(LIVE_MODE_OFF);
    if (new Set(input.approvals.map(row => row.id)).size !== input.approvals.length) throw new Error('Confirm each row once.');
    const db = await database();
    const queue = createSaveQueue({ db, actor: session.user.userId, save: (id, options) => saveApprovedEntry(id, { ...options, authenticatedSession: session }), recordSkipped: (id, failure) => recordSkippedSave(db, id, { ...failure, actor: String(session.user.userId) }) });
    const result = await groupExcess({ ...input, db, actor: session.user.userId, assess: assessCanonicalEntry, readOperation: id => erpRequest('GET', `/api/schedule/operations/${id}`), queue });
    if (result.queued) after(async () => { try { await queue.drain(); } catch { console.error('[group-excess] Durable recovery required.'); } });
    return Response.json(result, { status: input.action === 'approve' ? 202 : 200 });
  } catch (error) { return errorResponse(error, 400); }
}
