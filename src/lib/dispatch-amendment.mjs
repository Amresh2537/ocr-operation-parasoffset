import { createHash } from 'node:crypto';
import { uninvoicedDelivery, equalDispatchSnapshotNumber } from './dispatch-value-policy.mjs';

export const amendmentFields = {
  voucherDate: ['dispatchDate', 'Dispatch date'], quantity: ['dispatchQty', 'Quantity'],
  rate: ['rate', 'Rate'], poNumber: ['poNo', 'PO number'], linkedDnNos: ['linkedDnNos', 'Linked delivery notes'],
};
const text = value => String(value ?? '').trim();
const numeric = new Set(['dispatchQty', 'effectiveQty', 'rate', 'jobValue']);
// Avoid binary floating-point artifacts in the decimal-string ERP contract.
export function decimalProduct(left, right) {
  const parse = value => {
    const match = /^(\d+)(?:\.(\d+))?$/.exec(text(value));
    return match ? { coefficient: BigInt(match[1] + (match[2] || '')), scale: (match[2] || '').length } : null;
  };
  const a = parse(left), b = parse(right);
  if (!a || !b) return null;
  const scale = a.scale + b.scale;
  const digits = String(a.coefficient * b.coefficient).padStart(scale + 1, '0');
  return scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}`.replace(/0+$/, '').replace(/\.$/, '') : digits;
}
export function amendmentEqual(field, a, b) {
  if (numeric.has(field) && text(a) !== '' && text(b) !== '') return Number.isFinite(Number(a)) && Number(a) === Number(b);
  return text(a) === text(b);
}
export function amendmentSourceSnapshot(line) {
  return Object.fromEntries(['voucherNumber', 'voucherTypeName', 'partyName', 'itemName', 'description', 'jobReference', 'challanNo', 'serialReference', 'unit', ...Object.keys(amendmentFields)].map(key => [key, line[key] ?? '']));
}

// Updates use the ERP primary key, never a create request or a guessed allocation.
export function buildDispatchAmendment(line, transactions, { orders, allocationReasons = [] } = {}) {
  const original = line.sourceBeforeChange;
  const reasons = [...allocationReasons];
  if (!original) reasons.push('The previous source snapshot is unavailable. Reconcile this legacy entry manually.');
  const ids = [...new Set([line.erpTransactionId, ...(line.erpTransactions || []).map(row => row.id)].filter(value => value != null).map(String))];
  const candidates = transactions.filter(row => ids.includes(String(row.id)));
  if (ids.length !== 1 || candidates.length !== 1 || !/^\d+$/.test(ids[0])) reasons.push('A single existing ERP transaction could not be identified. Split or ambiguous entries require manual reconciliation.');
  const transaction = candidates.length === 1 ? candidates[0] : null;
  const changes = [], patch = {};
  if (original) {
    for (const key of ['voucherNumber', 'voucherTypeName', 'partyName', 'itemName', 'description', 'jobReference', 'serialReference', 'unit']) {
      if (text(original[key]) !== text(line[key])) {
        changes.push({ field: key, label: key, before: original[key], after: line[key] });
        reasons.push(`${key} changed; reconcile this identity separately using a fresh ERP correction preview. FMS S.No renumbering is separate from correcting a source reference.`);
      }
    }
    for (const [sourceField, [field, label]] of Object.entries(amendmentFields)) {
      if (sourceField === 'rate' && (uninvoicedDelivery(transaction || {}) || equalDispatchSnapshotNumber('rate', original.rate, line.rate))) continue;
      if (amendmentEqual(field, original[sourceField], line[sourceField])) continue;
      const after = text(line[sourceField]);
      if (field === 'dispatchQty' && (!(Number(after) > 0) || !Number.isFinite(Number(after)))) reasons.push('Quantity must be a positive number.');
      if (field === 'rate' && (after === '' || !Number.isFinite(Number(after)) || Number(after) < 0)) reasons.push('Rate must be a nonnegative number.');
      if (field === 'dispatchDate' && (!/^\d{4}-\d{2}-\d{2}$/.test(after) || !Number.isFinite(Date.parse(after)) || new Date(after).toISOString().slice(0, 10) !== after)) reasons.push('Dispatch date is invalid.');
      patch[field] = after;
      changes.push({ field, label, before: transaction?.[field] ?? original[sourceField], after });
    }
    if (text(original.challanNo) !== text(line.challanNo)) {
      changes.push({ field: 'challanNo', label: 'Challan number', before: transaction?.challanNo, after: text(line.challanNo) });
      if (!text(line.challanNo) || text(line.challanNo).length > 300) reasons.push('The corrected challan must be nonempty and at most 300 characters.');
      if (Object.keys(patch).length) reasons.push('Apply the challan identity correction separately from quantity, billing or document changes.');
      patch.challanNo = text(line.challanNo);
    }
    if ('dispatchQty' in patch) {
      if (transaction && !amendmentEqual('dispatchQty', transaction.dispatchQty, original.quantity)) reasons.push('ERP quantity no longer agrees with the previous source; reconcile it before changing quantity.');
      if (transaction && transaction.dispatchType !== 'Only for Invoice' && !amendmentEqual('effectiveQty', transaction.effectiveQty, transaction.dispatchQty)) reasons.push('ERP effective quantity differs from gross quantity. Reconcile its existing override before changing quantity.');
      patch.effectiveQty = transaction?.dispatchType === 'Only for Invoice' ? '0' : patch.dispatchQty;
      changes.push({ field: 'effectiveQty', label: 'Effective quantity', before: transaction?.effectiveQty ?? '', after: patch.effectiveQty });
    }
    if (('rate' in patch || 'dispatchQty' in patch) && transaction && !uninvoicedDelivery(transaction)) {
      const rate = 'rate' in patch ? patch.rate : transaction.rate;
      const quantity = 'dispatchQty' in patch ? patch.dispatchQty : transaction.dispatchQty;
      if ('rate' in patch && (transaction.isBillable === false || transaction.dispatchType === 'Delivery Note') && Number(patch.rate) !== 0) reasons.push('A nonbillable transaction cannot receive a nonzero rate. Reconcile the billing settings first.');
      if (transaction.isBillable === false || transaction.dispatchType === 'Delivery Note') patch.jobValue = '0';
      else {
        const product = decimalProduct(rate, quantity);
        if (product !== null) patch.jobValue = product;
        else reasons.push('ERP rate or quantity is unavailable or is not a plain decimal; the revised job value cannot be calculated safely.');
      }
      if ('jobValue' in patch) changes.push({ field: 'jobValue', label: 'Job value', before: transaction.jobValue ?? '', after: patch.jobValue });
    }
  }
  if (!Object.keys(patch).length) reasons.push('No supported ERP field changes were found. Reconcile source-only changes manually.');
  if ('linkedDnNos' in patch && transaction?.dispatchType !== 'Only for Invoice') reasons.push('Changing delivery-note links requires reconciliation of the dispatch type and previously counted quantity.');
  if (!line.sourcePresent || line.processingState !== 'SOURCE_CHANGED_AFTER_POST') reasons.push('This row is not an active changed voucher awaiting approval.');
  if (line.flags?.some(flag => flag.code === 'source_cancelled')) reasons.push('The source voucher was cancelled; reconcile its existing ERP transaction.');
  if (line.amendment?.status === 'VERIFICATION_REQUIRED') reasons.push('Verify the earlier update attempt before approving another update.');
  if (line.entryEdit?.status === 'VERIFICATION_REQUIRED') reasons.push('Verify the previous entry edit before updating this changed voucher.');
  let capacity = null;
  if (orders) {
    const matches = orders.filter(order => transaction?.dispatchOrderId != null ? String(order.id) === String(transaction.dispatchOrderId)
      : String(order.jobCardNo) === String(transaction?.jobCardNo) && text(order.itemName) === text(transaction?.itemName));
    const order = matches.length === 1 ? matches[0] : null;
    capacity = order && { id: order.id, pendingQty: order.pendingQty };
    if (!order || text(order.pendingQty) === '' || !Number.isFinite(Number(order.pendingQty)) || Number(order.pendingQty) < 0) reasons.push('The linked ERP order and its remaining quantity could not be verified.');
    else if (Number(patch.dispatchQty) - Number(transaction.dispatchQty) > Number(order.pendingQty) + 0.000001) reasons.push('The quantity increase exceeds the linked ERP order’s remaining quantity. Reconcile or approve the order separately.');
  }
  const baseline = transaction && Object.fromEntries(['id', 'challanNo', 'invoiceNo', 'dnNo', 'partyName', 'itemName', 'jobCardNo', 'dispatchOrderId', 'dispatchDate', 'dispatchQty', 'effectiveQty', 'rate', 'jobValue', 'poNo', 'linkedDnNos', 'dispatchType', 'isBillable', 'isAdhoc'].map(key => [key, transaction[key] ?? null]));
  const token = createHash('sha256').update(JSON.stringify([String(line._id), line.version, line.sourceFingerprint, baseline, patch, reasons, capacity])).digest('hex');
  return { version: line.version, verificationRequired: line.amendment?.status === 'VERIFICATION_REQUIRED', transactionId: transaction?.id ?? null, challanNo: transaction?.challanNo || original?.challanNo || '', changes, patch, reasons, token, canApprove: reasons.length === 0, baseline };
}

export function amendmentVerified(transaction, amendment) {
  return transaction && String(transaction.id) === String(amendment.transactionId)
    && Object.entries({ ...amendment.baseline, ...amendment.patch }).every(([field, value]) => amendmentEqual(field, transaction[field], value));
}
