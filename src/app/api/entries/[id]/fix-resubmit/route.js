import { ObjectId } from 'mongodb';
import { z } from 'zod';
import { database } from '@/lib/mongodb';
import { requireErpSession } from '@/lib/erp';
import { errorResponse } from '@/lib/http';
import { reopenRejectedRow } from '@/lib/erp-rejection.mjs';
import { saveApprovedEntry, pdfWriteMode } from '@/lib/pdf-save';
import { liveModeEnabled, LIVE_MODE_OFF } from '@/lib/write-mode.mjs';
import { POST as reviewRow } from '../review/route.js';
export const runtime = 'nodejs';
export const maxDuration = 300;
const schema = z.object({ rejectionAttemptId: z.string().min(1).max(100), confirmed: z.literal(true), review: z.object({ reviewNote: z.string().trim().min(8).max(1000) }).passthrough() });
export async function POST(request, context) {
  try {
    const session = await requireErpSession();
    if (!liveModeEnabled(pdfWriteMode())) throw new Error(LIVE_MODE_OFF);
    const { id } = await context.params;
    if (!ObjectId.isValid(id)) throw new Error('Invalid row ID.');
    const input = schema.parse(await request.json());
    const db = await database();
    await reopenRejectedRow({ db, id: new ObjectId(id), attemptId: input.rejectionAttemptId, actor: session.user.userId, remark: input.review.reviewNote });
    const reviewed = await reviewRow(new Request(request.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...input.review, deferSaveWarnings: true }) }), context);
    if (!reviewed.ok) return reviewed;
    const reviewOutcome = await reviewed.clone().json();
    if (reviewOutcome.status === "ALREADY_SAVED") return reviewed;
    // Use the existing worker; this always rereads pending and duplicate history,
    // records a new write intent and requires exact readback before Saved.
    return Response.json(await saveApprovedEntry(id, { authenticatedSession: session, directSave: false }));
  } catch (error) { return errorResponse(error, 400); }
}
