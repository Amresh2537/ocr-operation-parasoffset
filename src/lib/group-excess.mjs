import { erpGroupKey } from './erp-groups.mjs';
import { groupConfirmationValid } from './group-review.mjs';
import { pendingQuantityBlock } from './quantity-guard.mjs';
import { warningsForSave } from './save-warnings.mjs';
import { rowIssues, unresolvedIssues } from './review-issues.mjs';

const quantityWarning = reason => /^Qty .*pending .*excess |^Completed quantity .*exceeds ERP pending quantity /i.test(String(reason));
async function freshExcess(row, actor, assess, readOperation) {
  if (!groupConfirmationValid(row) || row.attemptId || !['PENDING_REVIEW', 'MATCHED'].includes(row.status) || ['QUEUED', 'RUNNING'].includes(row.saveQueue?.status)) throw new Error('Confirm the current group mapping; attempted or queued rows cannot receive an excess approval.');
  const detailPromise = readOperation(row.selectedOperationId);
  const [assessment, detail] = await Promise.all([assess({ ...row, reviewed: true }, { freshOperations: true, operationDetail: detailPromise }), detailPromise]);
  const candidate = { ...row, ...assessment.canonical };
  if (!groupConfirmationValid(candidate)) throw new Error('Fresh mapping changed. Confirm this row again.');
  if (detail.code !== 200 || !Array.isArray(detail.body?.completions) || Number(detail.body.operationKey || detail.body.operationId) !== Number(row.selectedOperationId) || (detail.body.jobCardNumber != null && Number(detail.body.jobCardNumber) !== Number(row.jobCardNumber))) throw new Error('Fresh operation identity/history could not be verified.');
  const pending = detail.body.pendingQty;
  if (pending == null || pending === '' || !Number.isFinite(Number(pending)) || Number(pending) < 0) throw new Error('Fresh pending is unverified. Individual review required.');
  const excess = pendingQuantityBlock(candidate.quantity, pending);
  if (!excess) throw new Error('This row has no fresh excess to approve.');
  assessment.overQuantity = { ...excess, erpCompletedQty: detail.body.workedQty ?? 'unverified' };
  assessment.warnings = [...new Set([...assessment.warnings, excess.reason])];
  const remaining = unresolvedIssues(candidate, rowIssues(candidate, { card: assessment.selectedCard, pendingQty: Number(pending), warnings: assessment.warnings })).filter(problem => problem.code !== 'qty_over_pending' && !(problem.code.startsWith('erp_warning_') && quantityWarning(problem.reason)));
  if (remaining.length) throw new Error(`Individual checks required: ${remaining.map(problem => problem.reason).join(' · ')}`);
  const caution = warningsForSave(row, assessment, actor);
  if (caution.fresh.some(reason => !quantityWarning(reason))) throw new Error('Other fresh warnings require individual confirmation.');
  return { assessment, caution, excess };
}
export async function groupExcess({ db, actor, key, action, approvals = [], assess, readOperation, queue, now = () => new Date() }) {
  const entries = db.collection('entries');
  const rows = (await entries.find({}).toArray()).filter(row => erpGroupKey(row) === key && ['MATCHED', 'PENDING_REVIEW'].includes(row.status));
  if (!rows.length) throw new Error('No mapped pending rows in this group.');
  const results = [];
  for (const row of rows) {
    const id = String(row._id);
    const approval = approvals.find(item => item.id === id);
    if (action === 'approve' && !approval) continue;
    try {
      const { assessment, caution, excess } = await freshExcess(row, String(actor), assess, readOperation);
      const at = now();
      if (action === 'preview') {
        const updated = await entries.updateOne({ _id: row._id, updatedAt: row.updatedAt, attemptId: { $exists: false }, 'saveQueue.status': { $nin: ['QUEUED', 'RUNNING'] } }, { $set: { pendingSaveWarningToken: caution.token, pendingSaveWarningIssuedAt: at, pendingSaveWarnings: caution.fresh } });
        if (!updated.modifiedCount) throw new Error('Row changed during preview. Refresh.');
        results.push({ id, status: 'NEEDS_APPROVAL', quantity: row.quantity, pendingQty: excess.pendingQty, excessQty: excess.excessQty, token: caution.token, page: row.page, sourceRow: row.sourceRow });
        continue;
      }
      const age = at - new Date(row.pendingSaveWarningIssuedAt);
      if (!approval.confirmed || approval.overQuantityOverride !== true || String(approval.remark || '').trim().length < 8 || approval.token !== caution.token || row.pendingSaveWarningToken !== caution.token || !Number.isFinite(age) || age < 0 || age >= 300000) throw new Error('Fresh excess changed or expired. Preview again, check this row and explicitly approve its excess.');
      const next = { ...row, ...assessment.canonical, status: 'MATCHED', reviewed: true, updatedAt: at };
      const bound = warningsForSave(next, assessment, String(actor));
      const updated = await entries.updateOne({ _id: row._id, updatedAt: row.updatedAt, pendingSaveWarningToken: caution.token, attemptId: { $exists: false }, 'saveQueue.status': { $nin: ['QUEUED', 'RUNNING'] } }, { $set: { status: 'MATCHED', reviewed: true, updatedAt: at, groupReviewHolds: [], pendingSaveWarningToken: bound.token, pendingSaveWarningIssuedAt: at, pendingSaveWarnings: caution.fresh, groupExcessApproval: { reviewer: String(actor), at, remark: approval.remark.trim(), quantity: row.quantity, pendingQty: excess.pendingQty, excessQty: excess.excessQty, token: bound.token } } });
      if (!updated.modifiedCount) throw new Error('Row changed during approval. Refresh.');
      // Every row has its own challenge; never reuse one row's override token.
      const queued = await queue.enqueue([id], { directSave: false, warningConfirmationToken: bound.token, overQuantityOverride: true, resolutionRemark: approval.remark.trim() });
      results.push(...queued.results);
    } catch (error) { results.push({ id, status: 'BLOCKED', reason: error.message }); }
  }
  return { results, queued: results.filter(result => result.status === 'QUEUED').length };
}
