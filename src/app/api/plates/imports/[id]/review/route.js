import { database } from '@/lib/mongodb';
import { erpRequest, requireErpSession } from '@/lib/erp';
import { plateId, publicPlateImport } from '@/lib/plate-processing';
import { plateReviewRequestSchema, plateReviewSchema, plateValidation, plateApprovalIssues } from '@/lib/plate-rules.mjs';
import { plateRowApproved } from '@/lib/plate-progress.mjs';
import { exactPlateCandidates } from '@/lib/plate-erp';
import { errorResponse } from '@/lib/http';
export const runtime = 'nodejs';
export const maxDuration = 300;
export async function POST(request, { params }) {
  try {
    const session = await requireErpSession(), { id } = await params;
    const input = plateReviewRequestSchema.parse(await request.json()), db = await database(), collection = db.collection('plate_imports');
    const record = await collection.findOne({ _id: plateId(id) });
    if (!record) return Response.json({ error: 'Register not found.' }, { status: 404 });
    if (record.status !== 'review' || record.version !== input.version) return Response.json({ error: 'Review changed or was already approved. Reload the register.' }, { status: 409 });
    const originalIds = new Set(record.rows.map(row => row.rowId));
    if (input.rows.length !== originalIds.size || new Set(input.rows.map(row => row.rowId)).size !== originalIds.size || input.rows.some(row => !originalIds.has(row.rowId))) throw new Error('Keep every original component row; exclude unwanted rows with a note.');
    // Physical page and source transcription remain immutable for the audit.
    const originals = new Map(record.rows.map(row => [row.rowId, row]));
    const rows = input.rows.map(row => {
      const original = originals.get(row.rowId);
      if (plateRowApproved(record, original)) {
        if (input.rowIds && !input.rowIds.includes(row.rowId)) return original;
        const normalized = plateReviewSchema.parse(original);
        const fields = Object.keys(row).filter(key => !['rawText', 'page'].includes(key));
        if (fields.some(key => JSON.stringify(row[key]) !== JSON.stringify(normalized[key]))) throw new Error('Submitted or confirmed rows cannot be changed. Reload the register.');
        return original;
      }
      return { ...row, page: original.page, rawText: original.rawText };
    });
    if (input.rowIds && (new Set(input.rowIds).size !== input.rowIds.length || input.rowIds.some(id => !originalIds.has(id)))) throw new Error('Select valid register rows.');
    const selectedRows = input.rowIds ? rows.filter(row => input.rowIds.includes(row.rowId)) : rows;
    const pendingRows = selectedRows.filter(row => !plateRowApproved(record, row));
    const included = pendingRows.filter(row => row.included), verified = [...(record.verified || [])];
    if (input.approve) {
      if (!selectedRows.length) throw new Error('Select at least one row.');
      const issues = plateApprovalIssues(pendingRows, { confirmed: input.confirmed }).map(issue => ({ ...issue, point: rows.findIndex(row => row.rowId === issue.rowId) + 1 }));
      if (issues.length) throw Object.assign(new Error(`Complete missing details for ${issues.length} point${issues.length === 1 ? '' : 's'} before approval.`), { issues });
      const freshReads = new Map();
      const freshRequest = (method, path) => {
        if (!freshReads.has(path)) freshReads.set(path, erpRequest(method, path));
        return freshReads.get(path);
      };
      const result = included.some(row => row.action !== 'cancelled') ? await freshRequest('GET', '/api/job-cards') : { code: 200, body: [] };
      if (result.code !== 200 || !Array.isArray(result.body)) throw new Error('ERP Job Cards could not be verified at approval.');
      const matchIssues = [];
      for (const row of included) {
        if (row.action === 'cancelled') {
          const validation = plateValidation(row, null, { confirmed: input.confirmed });
          if (!validation.canApprove) throw new Error(`Component ${row.component || row.rowId}: ${validation.issues.join(' ')}`);
          verified.push({ rowId: row.rowId, candidate: null, calculatedPlates: null, issuesAcknowledged: validation.issues, excludedFromErp: true });
          continue;
        }
        // Re-read upstream at approval; never trust browser-supplied match labels/IDs.
        const raw = result.body.filter(card => String(card.id) === row.cardKey.split(':')[0]);
        const candidate = (await exactPlateCandidates(raw, row, freshRequest)).find(card => card.cardKey === row.cardKey);
        const validation = plateValidation(row, candidate, { confirmed: input.confirmed });
        if (!validation.canApprove) matchIssues.push({ rowId: row.rowId, point: rows.indexOf(row) + 1, component: row.component, issues: validation.pendingIssues });
        verified.push({ rowId: row.rowId, candidate, calculatedPlates: validation.calculatedPlates, issuesAcknowledged: validation.issues });
      }
      if (matchIssues.length) throw Object.assign(new Error('Review the flagged ERP matches before approval.'), { issues: matchIssues });
    }
    const actor = { userId: String(session.user.userId), displayName: session.user.displayName || '', phone: session.user.phone }, now = new Date();
    const approvedRowIds = [...new Set([...(record.approvedRowIds || []), ...(input.approve ? selectedRows.map(row => row.rowId) : [])])];
    const fullyApproved = rows.every(row => approvedRowIds.includes(row.rowId));
    const confirmation = input.approve && input.confirmed ? { registerConfirmation: { confirmedAt: now, confirmedBy: actor, version: input.version, rowIds: selectedRows.map(row => row.rowId), scope: 'Selected rows: quantities, matches, exclusions and source uncertainties' } } : {};
    const set = { rows, updatedAt: now, reviewedBy: actor, ...confirmation, ...(input.approve ? { status: fullyApproved ? 'approved' : 'review', approvedRowIds, approvedAt: now, approvedBy: actor, verified, erpStatus: record.erpStatus || 'pending' } : {}) };
    const saved = await collection.findOneAndUpdate({ _id: record._id, status: 'review', version: input.version }, { $set: set, $inc: { version: 1 }, $push: { reviewHistory: { at: now, actor, approved: input.approve, version: input.version + 1, confirmedRowIds: input.approve ? selectedRows.map(row => row.rowId) : [], includedRowIds: included.map(row => row.rowId) } } }, { returnDocument: 'after' });
    if (!saved) return Response.json({ error: 'Another reviewer changed this register. Reload before saving.' }, { status: 409 });
    return Response.json({ import: publicPlateImport(saved) });
  } catch (error) { return errorResponse(error, 400); }
}
