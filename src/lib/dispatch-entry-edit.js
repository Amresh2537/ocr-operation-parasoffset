import "server-only";
import { ObjectId } from 'mongodb';
import { createHash, randomUUID } from 'node:crypto';
import { getDispatchTransactionById, findFmsEntries, listDispatchOrders } from './dispatch-erp-client.js';
import { lookupDispatchOrderForSerial } from './dispatch-order-lookup.mjs';
import { normalizeDispatchText } from './dispatch-rules.mjs';
import { previewErpCorrection, applyErpCorrection, verifyErpCorrection } from './dispatch-erp-correction.js';
import { appendDispatchAudit } from './dispatch-audit.js';

const fail = message => Object.assign(new Error(message), { status: 409 });
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const completed = ['POSTED', 'ALREADY_RECORDED'];
async function readLine(db, id) {
  if (!/^[a-f\d]{24}$/i.test(String(id))) throw fail('Invalid dispatch entry.');
  const line = await db.collection('dispatch_lines').findOne({ _id: new ObjectId(String(id)) });
  if (!line) throw fail('Entry not found.');
  return line;
}
function checkLine(line, version) {
  if (Number(line.version || 0) !== version) throw fail('This entry changed. Reload it before editing.');
  if (!completed.includes(line.processingState) || !line.sourcePresent || line.amendment?.status === 'VERIFICATION_REQUIRED') throw fail('Resolve the entry’s posting or source changes before editing.');
}
async function preview(line, values) {
  const jobCardNo = String(Number(values.jobCardNo)), serialReference = String(Number(values.serialReference));
  if (![values.jobCardNo, values.serialReference].every(value => /^\d{1,10}$/.test(value) && Number(value) > 0)) throw fail('Enter positive numeric job card and S.No references.');
  const ids = [...new Set([line.erpTransactionId, line.existingDispatch?.id, ...(line.erpTransactions || []).map(row => row.id)].filter(Boolean).map(Number))];
  if (ids.length !== 1 || !Number.isSafeInteger(ids[0])) throw fail('A single existing ERP transaction is required to edit this entry.');
  const transaction = await getDispatchTransactionById(ids[0]);
  if (!transaction || Number(transaction.id) !== ids[0]) throw fail('The existing ERP transaction could not be verified.');
  const lookup = await lookupDispatchOrderForSerial({ jobNo: jobCardNo, serialNumber: serialReference, date: line.voucherDate,
    partyName: transaction.partyName, itemName: transaction.itemName, itemCode: transaction.itemCode || '' }, { findFmsEntries, listDispatchOrders });
  if (!lookup.confirmed || normalizeDispatchText(lookup.fmsItem.partyName) !== normalizeDispatchText(transaction.partyName)
    || normalizeDispatchText(lookup.fmsItem.itemName) !== normalizeDispatchText(transaction.itemName)) throw fail('The JC and S.No must identify the same ERP buyer and item as this entry.');
  let correction = null;
  if (Number(transaction.jobCardNo) !== Number(jobCardNo)) {
    const orders = lookup.orders.filter(order => Number(order.jobCardNo) === Number(jobCardNo));
    if (orders.length !== 1 || !Number.isSafeInteger(Number(orders[0].jobCardId))) throw fail('A unique destination Job Card and order are required to change the ERP job.');
    correction = await previewErpCorrection({ kind: 'transaction', erpId: ids[0], patch: { jobCardNo: Number(jobCardNo), jobCardId: Number(orders[0].jobCardId) } });
  }
  const normalized = { jobCardNo, serialReference };
  return { version: Number(line.version || 0), values: normalized, transactionId: ids[0], correction,
    token: hash([String(line._id), line.version, line.sourceFingerprint, normalized, transaction, correction?.token]),
    before: { jobCardNo: line.overrides?.values?.jobCardNo || line.jobReference || '', serialReference: line.overrides?.values?.serialReference || line.serialReference || '' } };
}
export async function previewDispatchEntryEdit(db, id, input) {
  const line = await readLine(db, id);
  checkLine(line, input.version);
  if (line.entryEdit?.status === 'VERIFICATION_REQUIRED') throw fail('Verify the previous edit before making another change.');
  return preview(line, input.values);
}
async function save(db, line, fields) {
  const updated = await db.collection('dispatch_lines').findOneAndUpdate({ _id: line._id, version: line.version, processingState: line.processingState },
    { $set: { ...fields, updatedAt: new Date() }, $inc: { version: 1 } }, { returnDocument: 'after' });
  if (!updated) throw fail('This entry changed. Reload it before continuing.');
  return updated;
}
async function finish(db, line, edit, transaction, actor) {
  if (line.sourceFingerprint !== edit.sourceFingerprint) {
    const updated = await save(db, line, { entryEdit: { ...edit, status: 'VERIFIED' } });
    await appendDispatchAudit(db, updated, { actor, outcome: updated.processingState, message: 'Previous ERP edit verified. The source changed afterwards; review its current references separately.', resolved: false });
    return { status: 'VERIFIED', version: updated.version };
  }
  const override = { ...line.overrides, values: { ...line.overrides?.values, ...edit.values,
    ...(transaction?.dispatchOrderId ? { orderId: transaction.dispatchOrderId } : {}) }, note: edit.note, by: edit.actor, at: new Date() };
  const updated = await db.collection('dispatch_lines').findOneAndUpdate({ _id: line._id, version: line.version, processingState: line.processingState },
    { $set: { overrides: override, entryEdit: { ...edit, status: 'VERIFIED' }, updatedAt: new Date(),
      ...(transaction ? { erpTransactionId: transaction.id, erpTransactions: [transaction], existingDispatch: transaction,
        automaticMatch: { ...line.automaticMatch, jobCardNo: transaction.jobCardNo, orderId: transaction.dispatchOrderId },
        proposedPayloads: (line.proposedPayloads || []).map(payload => ({ ...payload, jobCardNo: transaction.jobCardNo, jobCardId: transaction.jobCardId, dispatchOrderId: transaction.dispatchOrderId })) } : {}) },
    $push: { overrideHistory: override }, $inc: { version: 1 } }, { returnDocument: 'after' });
  if (!updated) throw fail('Entry changed while saving. Reload and verify this edit.');
  await appendDispatchAudit(db, updated, { actor, outcome: updated.processingState, message: `Existing entry references edited: JC ${edit.values.jobCardNo}, S.No ${edit.values.serialReference}. ${edit.note}`, resolved: true });
  return { status: 'VERIFIED', version: updated.version };
}
export async function saveDispatchEntryEdit(db, id, input, actor) {
  if (!actor?.userId) throw fail('Sign in to edit entries.');
  const initial = await readLine(db, id);
  if (input.action !== 'verify') checkLine(initial, input.version);
  else if (Number(initial.version || 0) !== input.version) throw fail('This entry changed. Reload it before verifying.');
  const attemptId = randomUUID();
  const locked = await db.collection('dispatch_documents').findOneAndUpdate({ companyKey: initial.companyKey, voucherGuid: initial.voucherGuid,
    $or: [{ writeLock: { $exists: false } }, { 'writeLock.expiresAt': { $lt: new Date() } }] },
  { $set: { writeLock: { attemptId, expiresAt: new Date(Date.now() + 5 * 60_000) } } }, { returnDocument: 'after' });
  if (!locked) throw fail('This voucher is being updated. Try again when it finishes.');
  try {
    if (input.action !== 'verify' && locked.documentState && locked.documentState !== 'RECEIVED') throw fail('This source voucher is no longer active. Refresh before editing.');
    let line = await readLine(db, id);
    if (Number(line.version || 0) !== input.version) throw fail('This entry changed. Reload it before continuing.');
    if (input.action === 'verify') {
      const edit = line.entryEdit;
      if (edit?.status !== 'VERIFICATION_REQUIRED') throw fail('No edit is awaiting verification.');
      const operation = await db.collection('dispatch_erp_corrections').findOne({ _id: edit.operationId });
      if (!operation) {
        await save(db, line, { entryEdit: { ...edit, status: 'FAILED' } });
        throw fail('The edit stopped before an ERP update was sent. Check the changes again.');
      }
      const result = await verifyErpCorrection(db, edit.operationId);
      if (result.status !== 'VERIFIED') {
        if (result.status === 'REJECTED') await save(db, line, { entryEdit: { ...edit, status: 'REJECTED' } });
        return result;
      }
      return await finish(db, line, edit, result.verified, actor);
    }
    checkLine(line, input.version);
    if (line.entryEdit?.status === 'VERIFICATION_REQUIRED') throw fail('Verify the previous edit before making another change.');
    if (!input.approved || !input.note?.trim()) throw fail('Approve the preview and enter a note before saving.');
    const fresh = await preview(line, input.values);
    if (fresh.token !== input.token) throw fail('The entry or ERP data changed. Review a fresh preview.');
    const edit = { values: fresh.values, note: input.note, actor, sourceFingerprint: line.sourceFingerprint, at: new Date(), status: 'VERIFICATION_REQUIRED' };
    if (!fresh.correction) return await finish(db, line, edit, null, actor);
    if (line.reportOnly || line.syncMode !== 'LIVE') throw fail('ERP job changes are disabled for report-only entries.');
    const correction = fresh.correction;
    edit.operationId = hash([correction.kind, correction.erpId, correction.token]);
    line = await save(db, line, { entryEdit: edit });
    let result;
    try { result = await applyErpCorrection(db, { ...correction, companyKey: line.companyKey, approved: true, note: input.note }, actor); }
    catch (error) {
      const operation = await db.collection('dispatch_erp_corrections').findOne({ _id: edit.operationId });
      if (!operation) await save(db, line, { entryEdit: { ...edit, status: 'FAILED' } });
      throw error;
    }
    if (result.status === 'VERIFIED') return await finish(db, line, edit, result.verified, actor);
    if (result.status === 'REJECTED') await save(db, line, { entryEdit: { ...edit, status: 'REJECTED' } });
    return result;
  } finally {
    await db.collection('dispatch_documents').updateOne({ companyKey: initial.companyKey, voucherGuid: initial.voucherGuid, 'writeLock.attemptId': attemptId }, { $unset: { writeLock: '' } });
  }
}
