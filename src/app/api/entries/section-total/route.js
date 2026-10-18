import { ObjectId } from 'mongodb';
import { z } from 'zod';
import { database } from '@/lib/mongodb';
import { requireErpSession } from '@/lib/erp';
import { errorResponse } from '@/lib/http';
import { groupReviewSnapshot } from '@/lib/group-review.mjs';
import { groupReviewToken } from '@/lib/erp-groups.mjs';
import { sectionTotalChanges, sectionTotalKey, sectionTotalSelection } from '@/lib/section-total.mjs';
import { sourcePageComplete } from '@/lib/source-page-completion.mjs';

export const runtime = 'nodejs';
const schema = z.object({ rows: z.array(z.object({ id: z.string(), snapshot: z.string() })).min(2).max(100),
  excludedRows: z.array(z.object({ id: z.string(), confirmed: z.literal(true) })).max(100).default([]) });
export async function POST(request) {
  let session;
  try {
    const actor = await requireErpSession();
    const input = schema.parse(await request.json());
    if (new Set(input.rows.map(row => row.id)).size !== input.rows.length || input.rows.some(row => !ObjectId.isValid(row.id))) throw new Error('Choose distinct valid rows.');
    const db = await database();
    session = db.client.startSession();
    const result = await session.withTransaction(async () => {
      const entries = db.collection('entries');
      const options = { session };
      const found = await entries.find({ _id: { $in: input.rows.map(row => new ObjectId(row.id)) } }, options).toArray();
      let rows = input.rows.map(submitted => {
        const row = found.find(row => String(row._id) === submitted.id);
        if (!row || (submitted.snapshot !== groupReviewSnapshot(row) && submitted.snapshot !== groupReviewToken(row))) throw new Error('Rows changed. Refresh before creating the total.');
        return row;
      });
      const now = new Date();
      if (!sectionTotalKey(rows[0]) || rows.some(row => sectionTotalKey(row) !== sectionTotalKey(rows[0]))) throw new Error('Choose one PDF section/job group, page and side. Front and Back rows must be totalled separately.');
      const fileId = String(rows[0].fileId || '');
      const sourceFile = ObjectId.isValid(fileId) ? await db.collection('files').findOne({ _id: new ObjectId(fileId) }, { ...options, projection: { completedPages: 1, documentComplete: 1 } }) : null;
      rows = rows.map(row => ({ ...row, sourcePageComplete: sourcePageComplete(row, sourceFile) }));
      if (rows.some(row => !row.sourcePageComplete && (row.documentComplete === false || Array.isArray(sourceFile?.completedPages)))) throw new Error('Complete PDF extraction for this page before creating a section total. Open Documents to resume extraction or check its error.');
      const included = sectionTotalSelection(rows, input.excludedRows);
      const changes = sectionTotalChanges(included, actor.user.userId, now);
      const excludedIds = new Set(input.excludedRows.map(row => row.id));
      changes.sectionTotal.excludedRows = rows.filter(row => excludedIds.has(String(row._id))).map(row => ({
        id: String(row._id), sourceRow: row.sourceRow, quantity: row.quantity, rawText: row.rawText,
        originalSource: row.originalSource, reason: 'Reviewer checked PDF and explicitly excluded this cancelled/non-production row.',
        confirmedBy: String(actor.user.userId), confirmedAt: now,
      }));
      const sectionRows = await entries.find({ fileId: rows[0].fileId, page: rows[0].page, status: { $ne: 'SUPERSEDED' } }, options).toArray();
      const members = sectionRows.filter(row => sectionTotalKey(row) === sectionTotalKey(rows[0]) && !['SAVED', 'ALREADY_SAVED', 'REJECTED', 'IGNORED', 'CANCELLED', 'DUPLICATE'].includes(row.status));
      if (members.length !== rows.length || members.some(row => !input.rows.some(submitted => submitted.id === String(row._id)))) throw new Error('Select every unsaved source row for this PDF section/job group and side. Rows already reviewed or saved must be checked before creating a total.');
      for (const row of rows) {
        const primary = String(row._id) === String(included[0]._id);
        const changed = await entries.updateOne({ _id: row._id, updatedAt: row.updatedAt, status: { $in: ['PENDING_REVIEW', 'MATCHED'] }, attemptId: { $exists: false }, 'saveQueue.status': { $nin: ['PREPARING', 'QUEUED', 'RUNNING'] } }, {
          $set: primary ? changes : { status: 'SUPERSEDED', aggregatedIntoEntryId: included[0]._id, ...(excludedIds.has(String(row._id)) ? { sectionTotalExclusion: changes.sectionTotal.excludedRows.find(value => value.id === String(row._id)) } : {}), updatedAt: now },
          $unset: { semanticKey: '', saveQueue: '', machineSelectionReview: '', jobNumberMatchReview: '', jobIdentityResolution: '', pendingWarnings: '', pendingSaveWarnings: '', pendingSaveWarningToken: '', pendingSaveWarningIssuedAt: '', lastValidationError: '', lastValidationReasonCode: '', duplicateBlockedReason: '' },
          $push: { events: { at: now, status: primary ? 'PENDING_REVIEW' : 'SUPERSEDED', message: `Group ${changes.sectionTotal.label}: ${included.length} source rows combined into quantity ${changes.quantity}; ${input.excludedRows.length} cancelled/non-production rows explicitly excluded.`, actor: String(actor.user.userId) } },
        }, options);
        if (!changed.modifiedCount) throw new Error('Row changed during aggregation. Refresh and retry.');
      }
      return { id: String(included[0]._id), quantity: changes.quantity, rowCount: included.length, excludedCount: input.excludedRows.length,
        message: `${included.length} rows combined: total ${changes.quantity}. Confirm the total entry and submit it to ERP.` };
    }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' }, timeoutMS: 20000, maxCommitTimeMS: 5000 });
    return Response.json(result);
  } catch (error) { return errorResponse(error, 400); }
  finally { await session?.endSession(); }
}
