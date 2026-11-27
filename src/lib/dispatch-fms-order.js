import { createHash } from 'node:crypto';
import { dispatchSourceReferences } from '../../bridge/dispatch-references.mjs';
import { matchingDispatchOrdersForFmsEntry, normalizeDispatchText, clientMatches } from './dispatch-rules.mjs';
import { postingPartyMatches } from './dispatch-posting-rules.mjs';
import { dispatchDocumentIdentity } from './dispatch-document-identity.mjs';
import { dispatchSourcePostingBlock } from './dispatch-review-summary.mjs';
import { fmsEntriesForVoucherYear } from './dispatch-fiscal-year.mjs';
import { dispatchProgressFrom } from './dispatch-progress.mjs';
import { findFmsEntries, listDispatchOrders, listDispatchTransactions, createDispatchOrder, getDispatchOrder, checkDispatchDuplicate, dispatchWritesEnabled } from './dispatch-erp-client';

const blocked = message => Object.assign(Error(message), { status: 409, issues: [message] });
const numeric = value => Number(String(value ?? '').replaceAll(',', ''));

// Explicit manual Save only. Lookup/recheck never creates business records.
export async function ensureFmsDispatchOrder(db, line, actor) {
  if (actor?.type !== 'user' || !actor.userId) throw blocked('Sign in before saving an FMS dispatch.');
  if (!dispatchWritesEnabled()) throw blocked('ERP writes are disabled.');
  if (line.attemptId || line.erpTransactionId || line.sourcePresent === false || line.reviewHold
    || !['UNPROCESSED', 'REVIEW_REQUIRED', 'READY_TO_POST', 'ERROR'].includes(line.processingState))
    throw blocked('Verify the source and any existing ERP write before preparing its FMS order.');
  const sourceBlock = dispatchSourcePostingBlock(line);
  if (sourceBlock) throw blocked(sourceBlock);
  const source = dispatchSourceReferences(line);
  const job = String(source.jobCardNo || source.jobReference || ''), serial = String(source.serialReference || '');
  const identity = dispatchDocumentIdentity(source);
  if (!/^\d+$/.test(job) || !/^\d+$/.test(serial) || !identity.documentNumber || !identity.transactionKey
    || !/^\d{4}-\d{2}-\d{2}$/.test(source.voucherDate || '') || source.voucherDate < dispatchProgressFrom
    || !source.partyName || !(numeric(source.quantity) > 0)
    || source.linkedDnNos || source.isCancelled || (source.isOptional && !identity.delivery))
    throw blocked('A complete physical source with verified JC, S.No, date, buyer and quantity is required. Linked invoices must use their existing delivery.');
  const entries = fmsEntriesForVoucherYear(await findFmsEntries({ jobNo: job, serialNumber: serial, voucherDate: source.voucherDate }), source.voucherDate);
  const targets = entries.filter(entry => Number(entry.jobNo) === Number(job) && Number(entry.serialNumber) === Number(serial));
  if (targets.length !== 1) throw blocked('The corrected JC and S.No must identify one FMS item before saving.');
  const target = targets[0];
  const title = normalizeDispatchText(target.itemName);
  const printed = normalizeDispatchText([source.itemName, source.description].filter(Boolean).join(' '));
  if (!target.id || !(Number(target.jobCardId) > 0) || !title || !printed.includes(title)
    || !clientMatches(source.partyName, target.partyName) || !(numeric(target.qty) > 0) || numeric(source.quantity) > numeric(target.qty))
    throw blocked('FMS product, buyer, internal JC identity or order quantity does not agree with this source. Correct the mismatch before saving.');
  const readOrders = async () => [...new Map((await Promise.all([
    listDispatchOrders({ jobCardNo: job }), listDispatchOrders({ jobCardId: target.jobCardId }),
  ])).flat().map(order => [String(order.id), order])).values()];
  const matching = orders => matchingDispatchOrdersForFmsEntry(target, orders, entries, source.partyName);
  const conflicting = orders => orders.some(order => Number(order.jobCardNo) === Number(job) && normalizeDispatchText(order.itemName) === title);
  const validateOrder = order => order && matching([order]).length === 1
    && numeric(order.orderQty) === numeric(target.qty) && Number(order.jobCardId) === Number(target.jobCardId)
    && postingPartyMatches(order.partyName, source.partyName);
  let orders = await readOrders(), matches = matching(orders);
  if (matches.length === 1) return matches[0];
  if (matches.length > 1 || conflicting(orders))
    throw blocked('An existing ERP product order has conflicting identity or allocation. Reconcile it instead of creating another order.');
  const [duplicate, transactions] = await Promise.all([
    checkDispatchDuplicate({ challanNo: identity.transactionKey, invoiceNo: identity.invoiceNo || undefined, dnNo: identity.dnNo || undefined }),
    listDispatchTransactions({ jobCardNo: job }),
  ]);
  if (duplicate?.challanExists || duplicate?.invoiceExists || duplicate?.dnExists
    || transactions.some(tx => Number(tx.jobCardNo) === Number(job) && normalizeDispatchText(tx.itemName) === title
      && clientMatches(tx.partyName, target.partyName)))
    throw blocked('ERP already has matching document or product dispatch history. Reconcile that history before preparing an FMS order.');
  const _id = createHash('sha256').update(JSON.stringify([line.companyKey, target.id, target.jobCardId])).digest('hex');
  const collection = db.collection('dispatch_fms_order_links');
  const prior = await collection.findOne({ _id });
  if (prior) throw blocked('An earlier FMS order preparation needs verification. No order creation will be resent automatically.');
  const payload = { jobCardNo: Number(job), jobCardId: Number(target.jobCardId), partyName: source.partyName,
    itemName: target.itemName, itemCode: target.itemCode || '', poNo: target.poNumber || '', orderQty: String(numeric(target.qty)), unit: source.unit || 'pcs' };
  try {
    await collection.insertOne({ _id, status: 'SENDING', companyKey: line.companyKey, lineId: line._id,
      fmsItem: target, payload, actor, startedAt: new Date() });
  } catch (error) {
    if (error.code === 11000) throw blocked('Another save is preparing this FMS item. Recheck its existing order before retrying.');
    throw error;
  }
  try {
    // Recheck after claiming the durable intent to avoid our own creation race.
    orders = await readOrders(); matches = matching(orders);
    if (matches.length > 1 || (!matches.length && conflicting(orders))) throw blocked('Conflicting ERP orders appeared during preparation; review their allocation.');
    const created = matches[0] || await createDispatchOrder(payload, { idempotencyKey: `fms-order:${_id}` });
    const saved = await getDispatchOrder(created.id);
    if (!validateOrder(saved)) throw blocked('The FMS order could not be verified after preparation. Check the existing order; do not recreate it.');
    await collection.updateOne({ _id }, { $set: { status: 'VERIFIED', orderId: saved.id, verifiedAt: new Date() } });
    return saved;
  } catch (error) {
    await collection.updateOne({ _id }, { $set: { status: 'VERIFICATION_REQUIRED', lastError: String(error.message).slice(0, 1000), updatedAt: new Date() } });
    throw error;
  }
}
