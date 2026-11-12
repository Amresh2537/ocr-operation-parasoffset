import "server-only";
import { ObjectId } from 'mongodb';
import { randomUUID } from 'node:crypto';
import { buildDispatchAmendment, amendmentVerified, amendmentSourceSnapshot } from './dispatch-amendment.mjs';
import { listDispatchTransactions, listDispatchOrders, patchDispatchTransaction, dispatchWritesEnabled, checkDispatchDuplicate } from './dispatch-erp-client';
import { appendDispatchAudit } from './dispatch-audit';
import { verifyLinkedNotes } from './dispatch-linked-notes';

const fail = message => Object.assign(new Error(message), { status: 409 });
async function readLine(db, id) {
  if (!/^[a-f\d]{24}$/i.test(String(id))) throw fail('Invalid dispatch line.');
  const line = await db.collection('dispatch_lines').findOne({ _id: new ObjectId(String(id)) });
  if (!line) throw fail('Dispatch line not found.');
  return line;
}
async function transactionsFor(line) {
  const challanNo = line.amendment?.challanNo || line.sourceBeforeChange?.challanNo || line.challanNo;
  if (!challanNo) throw fail('The original ERP challan is unavailable; manual reconciliation is required.');
  return listDispatchTransactions({ challanNo });
}
export async function previewDispatchAmendment(db, id) {
  const line = await readLine(db, id);
  return freshPreview(db, line);
}
async function freshPreview(db, line) {
  const transactions = await transactionsFor(line);
  const preview = buildDispatchAmendment(line, transactions);
  if (!preview.canApprove) return preview;
  const options = {};
  if ('dispatchQty' in preview.patch && Number(preview.patch.dispatchQty) > Number(preview.baseline.dispatchQty)
    && preview.baseline.isAdhoc !== true && !['Only for Invoice', 'Material Return'].includes(preview.baseline.dispatchType)) {
    options.orders = await listDispatchOrders({ jobCardNo: preview.baseline.jobCardNo });
  }
  if (preview.baseline.dispatchType === 'Only for Invoice' && ('dispatchQty' in preview.patch || 'linkedDnNos' in preview.patch)) {
    options.allocationReasons = [];
    const revised = { ...preview.baseline, ...preview.patch };
    const siblings = await db.collection('dispatch_lines').find({ companyKey: line.companyKey, voucherGuid: line.voucherGuid, sourcePresent: true, _id: { $ne: line._id } }).toArray();
    if (!String(revised.linkedDnNos || '').trim()) options.allocationReasons.push('The invoice must retain verified delivery-note references.');
    else if (siblings.some(row => !['POSTED', 'ALREADY_RECORDED'].includes(row.processingState) || !row.proposedPayloads?.length)) options.allocationReasons.push('Resolve every sibling invoice item before changing its delivery-note allocation.');
    else {
      try {
        await verifyLinkedNotes(db, [...siblings, { ...line, source: undefined, description: '', overrides: undefined,
          itemName: revised.itemName, linkedDnNos: revised.linkedDnNos, proposedPayloads: [revised] }]);
      } catch (error) {
        if (error.code !== 'DISPATCH_REVIEW_HOLD') throw error;
        options.allocationReasons.push(error.message);
      }
    }
  }
  return buildDispatchAmendment(line, transactions, options);
}
async function save(db, line, fields) {
  const result = await db.collection('dispatch_lines').findOneAndUpdate({ _id: line._id, version: line.version },
    { $set: { ...fields, updatedAt: new Date() }, $inc: { version: 1 } }, { returnDocument: 'after' });
  if (!result) throw fail('The source changed in another session. Refresh and review it again.');
  return result;
}
async function withLease(db, id, input, work, { verification = false } = {}) {
  const initial = await readLine(db, id);
  if (initial.version !== input.version) throw fail('This entry changed. Review the latest comparison before approving.');
  const attemptId = randomUUID();
  const locked = await db.collection('dispatch_documents').findOneAndUpdate({ companyKey: initial.companyKey, voucherGuid: initial.voucherGuid,
    $or: [{ writeLock: { $exists: false } }, { 'writeLock.expiresAt': { $lt: new Date() } }] },
  { $set: { writeLock: { attemptId, expiresAt: new Date(Date.now() + 5 * 60_000) } } }, { returnDocument: 'after' });
  if (!locked) throw fail('This voucher is being synced or updated. Refresh and try again.');
  try {
    const line = await readLine(db, id);
    if (line.version !== input.version || (!verification && (!line.sourcePresent || line.processingState !== 'SOURCE_CHANGED_AFTER_POST'
      || (locked.documentState && locked.documentState !== 'RECEIVED')))) throw fail('This voucher changed, was cancelled, or is no longer awaiting amendment review.');
    return await work(line, attemptId);
  } finally {
    await db.collection('dispatch_documents').updateOne({ companyKey: initial.companyKey, voucherGuid: initial.voucherGuid, 'writeLock.attemptId': attemptId }, { $unset: { writeLock: '' } });
  }
}
async function settle(db, line, transactions, actor) {
  const transaction = transactions.find(row => String(row.id) === String(line.amendment.transactionId));
  if (!amendmentVerified(transaction, line.amendment)) return line;
  const sourceChangedAgain = line.sourceFingerprint !== line.amendment.sourceFingerprint || !line.sourcePresent || line.processingState !== 'SOURCE_CHANGED_AFTER_POST';
  const result = await save(db, line, { processingState: sourceChangedAgain ? line.processingState : 'POSTED', amendment: { ...line.amendment, status: 'VERIFIED', verifiedAt: new Date() },
    sourceBeforeChange: sourceChangedAgain ? line.amendment.approvedSource : null, erpTransactionId: transaction.id, erpTransactions: [transaction], existingDispatch: transaction,
    proposedPayloads: [transaction], writePayloads: [transaction], verifiedAt: new Date(), lastTechnicalError: '',
    flags: sourceChangedAgain ? line.flags : (line.flags || []).filter(flag => flag.code !== 'source_changed_after_post') });
  await appendDispatchAudit(db, result, { actor, outcome: result.processingState, apiResponse: { previous: line.amendment.baseline, updated: transaction }, message: 'Approved change verified on the existing ERP transaction; no new entry was created.', resolved: !sourceChangedAgain });
  return result;
}
export async function approveDispatchAmendment(db, id, input, actor) {
  if (!actor?.userId) throw fail('Sign in to approve dispatch changes.');
  if (input.approved !== true || !String(input.note || '').trim()) throw fail('Explicit approval and a review note are required.');
  if (!dispatchWritesEnabled()) throw fail('ERP updates are disabled on this server.');
  return withLease(db, id, input, async (line, attemptId) => {
    if (line.reportOnly || line.syncMode !== 'LIVE') throw fail('Report-only vouchers cannot update ERP.');
    const preview = await freshPreview(db, line);
    if (preview.token !== input.token) throw fail('Source or ERP data changed since the comparison was displayed. Refresh and approve the latest values.');
    if (!preview.canApprove) throw fail(preview.reasons.join(' '));
    const duplicate = await checkDispatchDuplicate({ invoiceNo: preview.baseline.invoiceNo || undefined, dnNo: preview.baseline.dnNo || undefined, excludeId: preview.transactionId });
    if (duplicate?.invoiceExists || duplicate?.dnExists) throw fail('Another ERP entry uses this document number; reconcile it first.');
    // Persist exact approved values and the reviewer before any ERP request.
    let current = await save(db, line, { amendment: { ...preview, sourceFingerprint: line.sourceFingerprint, approvedSource: amendmentSourceSnapshot(line), status: 'VERIFICATION_REQUIRED', attemptId, approvedBy: actor, approvedAt: new Date(), note: input.note }, lastTechnicalError: '' });
    await appendDispatchAudit(db, current, { actor, outcome: 'AMENDMENT_APPROVED', attemptId,
      apiCall: { endpoint: `/api/dispatch-service/transactions/${preview.transactionId}`, method: 'PATCH', previous: preview.baseline, patch: preview.patch, note: input.note }, message: 'User approved changes to the existing ERP entry.', resolved: false });
    try {
      await patchDispatchTransaction(preview.transactionId, preview.patch, { idempotencyKey: attemptId });
    } catch (error) {
      current = await save(db, current, { lastTechnicalError: `Update outcome needs verification: ${String(error.message).slice(0, 700)}. Do not resend.` });
    }
    let transactions;
    try { transactions = await transactionsFor(current); }
    catch (error) {
      return save(db, current, { lastTechnicalError: `ERP update could not be verified: ${String(error.message).slice(0, 700)}. No automatic retry will be made.` });
    }
    return settle(db, current, transactions, actor);
  });
}
export async function verifyDispatchAmendment(db, id, input, actor) {
  return withLease(db, id, input, async line => {
    if (line.amendment?.status !== 'VERIFICATION_REQUIRED') throw fail('No uncertain amendment is awaiting verification.');
    // GET only. An uncertain PATCH must never be resent by verification.
    return settle(db, line, await transactionsFor(line), actor);
  }, { verification: true });
}
export async function rejectDispatchAmendment(db, id, input, actor) {
  return withLease(db, id, input, async line => {
    if (line.amendment?.status === 'VERIFICATION_REQUIRED') throw fail('Verify the earlier ERP update before rejecting this change.');
    const result = await save(db, line, { processingState: 'REJECTED', amendment: { status: 'REJECTED', rejectedAt: new Date(), rejectedBy: actor, note: input.note, rejectedSource: amendmentSourceSnapshot(line) } });
    await appendDispatchAudit(db, result, { actor, outcome: 'REJECTED', message: `Source amendment rejected; existing ERP entry retained. ${input.note}`, resolved: true });
    return result;
  });
}
