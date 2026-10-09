import "server-only";
import { database } from './mongodb';
import { erpRequest } from './erp';
import { verifyPlateSelection } from './plate-erp';
import { plateWritePlan, matchingPlateBatch } from './plate-erp-rules.mjs';
import { plateRowApproved, plateRowDone, mergePlateResults, plateProgressStatus } from './plate-progress.mjs';
import { liveModeEnabled } from './write-mode.mjs';

export function plateWritesEnabled() { return liveModeEnabled(process.env.PLATE_ERP_WRITE_MODE); }
export async function submitApprovedPlates(record, actor, { db, request = erpRequest, verify = verifyPlateSelection, rowIds } = {}) {
  if (!plateWritesEnabled()) throw new Error('Plate ERP live mode is off. Set PLATE_ERP_WRITE_MODE=live to enable approved plate submissions.');
  if (!rowIds && record.status === 'review') rowIds = (record.approvedRowIds || []).filter(id => record.rows.some(row => row.rowId === id && !plateRowDone(record, row)));
  if (record.status !== 'approved' && !(rowIds?.length && record.status === 'review')) throw new Error('Approve the register before saving plates to ERP.');
  if (rowIds && (new Set(rowIds).size !== rowIds.length || rowIds.some(id => !record.rows.some(row => row.rowId === id)))) throw new Error('Select valid register rows.');
  const selectedRows = record.rows.filter(row => !rowIds || rowIds.includes(row.rowId));
  if (selectedRows.some(row => !plateRowApproved(record, row))) throw new Error('Confirm the selected rows before saving plates to ERP.');
  db ||= await database();
  const attempts = db.collection('plate_save_attempts'), results = [], plans = [];
  // Complete all job/item/date preflight checks before the first write.
  for (const row of selectedRows.filter(row => row.included && row.action !== 'cancelled' && !plateRowDone(record, row))) {
    const approval = record.verified?.find(item => item.rowId === row.rowId);
    if (!approval?.candidate) throw new Error('An included component has no verified approval.');
    const candidate = await verify(row, approval.candidate, request);
    plans.push(plateWritePlan(record, row, candidate));
  }
  const existing = plans.length ? await request('GET', '/api/plate-additions') : { code: 200, body: [] };
  if (existing.code !== 200 || !Array.isArray(existing.body)) throw new Error('Existing ERP plate batches could not be checked; no new batches were posted.');
  for (const plan of plans) {
    const initial = { _id: plan.key, importId: String(record._id), rowId: plan.rowId, plan, status: 'ready', createdAt: new Date() };
    await attempts.updateOne({ _id: plan.key }, { $setOnInsert: initial }, { upsert: true });
    const prior = await attempts.findOne({ _id: plan.key });
    if (prior.status === 'saved') { results.push({ rowId: plan.rowId, status: 'saved', batchId: prior.batchId }); continue; }
    const markerBatches = existing.body.filter(batch => String(batch.notes || '').includes(plan.marker));
    if (markerBatches.length) {
      if (markerBatches.length !== 1 || !matchingPlateBatch(markerBatches[0], plan)) {
        results.push({ rowId: plan.rowId, status: 'unknown', message: 'ERP source marker has conflicting/duplicate batches. Reconcile before posting.' }); break;
      }
      const batchId = markerBatches[0].id;
      await attempts.updateOne({ _id: plan.key }, { $set: { status: 'saved', batchId, reconciledAt: new Date() } });
      results.push({ rowId: plan.rowId, status: 'saved', batchId }); continue;
    }
    if (['sending', 'unknown'].includes(prior.status)) {
      results.push({ rowId: plan.rowId, status: 'unknown', message: 'Previous write outcome is unresolved. No automatic retry; verify this batch in ERP.' }); break;
    }
    if (JSON.stringify(prior.plan.payload) !== JSON.stringify(plan.payload) || prior.plan.path !== plan.path) throw new Error('Approved ERP payload changed since the first save attempt. Reconcile before submitting.');
    const claimed = await attempts.findOneAndUpdate({ _id: plan.key, status: { $in: ['ready', 'failed'] } }, { $set: { status: 'sending', submittedBy: actor, startedAt: new Date() } }, { returnDocument: 'after' });
    if (!claimed) { results.push({ rowId: plan.rowId, status: 'unknown', message: 'Another submission is in progress. Refresh or reconcile its result.' }); break; }
    let response;
    try { response = await request('POST', plan.path, plan.payload); }
    catch {
      await attempts.updateOne({ _id: plan.key, status: 'sending' }, { $set: { status: 'unknown', finishedAt: new Date() } });
      results.push({ rowId: plan.rowId, status: 'unknown', message: 'ERP write outcome is unknown. Reconcile before retrying.' }); break;
    }
    if (response.code >= 200 && response.code < 300 && matchingPlateBatch(response.body, plan)) {
      await attempts.updateOne({ _id: plan.key }, { $set: { status: 'saved', batchId: response.body.id, finishedAt: new Date() } });
      results.push({ rowId: plan.rowId, status: 'saved', batchId: response.body.id });
    } else {
      const status = [400, 401, 403, 404, 422, 429].includes(response.code) ? 'failed' : 'unknown';
      await attempts.updateOne({ _id: plan.key }, { $set: { status, httpStatus: response.code, finishedAt: new Date() } });
      results.push({ rowId: plan.rowId, status, message: `ERP plate save returned HTTP ${response.code}; ${status === 'unknown' ? 'verify before retrying' : 'correct the ERP/API issue before retrying'}.` }); break;
    }
  }
  for (const row of selectedRows) {
    if (plateRowDone(record, row)) results.push(record.erpResults?.find(result => result.rowId === row.rowId) || { rowId: row.rowId, status: 'saved' });
    else if (!row.included || row.action === 'cancelled') results.push({ rowId: row.rowId, status: 'skipped', message: row.action === 'cancelled' ? 'Cancelled; no plates added.' : 'Excluded; no plates added.' });
  }
  const savedCount = results.filter(result => result.status === 'saved').length;
  const merged = mergePlateResults(record.erpResults, results);
  const erpStatus = plateProgressStatus(record.rows, merged);
  // Merge against the latest document atomically so simultaneous different-row
  // submissions retain both receipts. A completed row can never regress.
  const prior = { $ifNull: ['$erpResults', []] };
  const completedIds = { $map: { input: { $filter: { input: prior, as: 'r', cond: { $in: ['$$r.status', ['saved', 'skipped']] } } }, as: 'r', in: '$$r.rowId' } };
  const completedCount = { $size: { $filter: { input: '$erpResults', as: 'r', cond: { $in: ['$$r.status', ['saved', 'skipped']] } } } };
  const allDone = { $eq: [completedCount, { $size: '$rows' }] };
  await db.collection('plate_imports').updateOne({ _id: record._id }, [
    { $set: { erpResults: { $concatArrays: [
      { $filter: { input: prior, as: 'r', cond: { $or: [{ $not: [{ $in: ['$$r.rowId', results.map(result => result.rowId)] }] }, { $in: ['$$r.status', ['saved', 'skipped']] }] } } },
      { $filter: { input: { $literal: results }, as: 'r', cond: { $not: [{ $in: ['$$r.rowId', completedIds] }] } } },
    ] } } },
    { $set: { erpUpdatedAt: new Date(),
      status: { $cond: [allDone, 'approved', '$status'] },
      erpStatus: { $cond: [allDone, 'saved', { $cond: [{ $gt: [{ $size: { $filter: { input: '$erpResults', as: 'r', cond: { $eq: ['$$r.status', 'unknown'] } } } }, 0] }, 'unknown', { $cond: [{ $gt: [completedCount, 0] }, 'partial', 'failed'] }] }] },
    } },
  ]);
  return { erpStatus, results: merged, savedCount, total: selectedRows.filter(row => row.included && row.action !== 'cancelled').length, cancellationsExcluded: selectedRows.filter(row => row.included && row.action === 'cancelled').length };
}
