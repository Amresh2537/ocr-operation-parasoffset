import { createHash } from 'node:crypto';
import { dispatchSourceReferences } from '../../bridge/dispatch-references.mjs';
import { dispatchDocumentIdentity } from './dispatch-document-identity.mjs';
import { applyStandingInstructions, standingInstructionMatches } from './dispatch-standing-instructions.mjs';
import { dispatchWirePayload } from './dispatch-payload-contract.mjs';
import { planDeliveryReconciliation } from './dispatch-delivery-reconciliation.mjs';

export const nonJobText = value => String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toUpperCase();
const number = value => value == null || String(value).trim() === '' ? NaN : Number(String(value).replaceAll(',', ''));
export function nonJobSource(line) {
  // Old workaround JC/S.No overrides must not turn non-job sales into production.
  // Preserve the original document plus legitimate quantity/reference corrections.
  const values = Object.fromEntries(Object.entries(line.overrides?.values || {}).filter(([key]) => !['jobCardNo', 'orderId', 'serialReference'].includes(key)));
  return dispatchSourceReferences({ ...line, linkedInvoiceMatch: undefined, overrides: { ...line.overrides, buyerConfirmation: undefined, values } });
}
export function nonJobPolicy(source, rules) {
  if (source.jobReference || source.serialReference) return null;
  const matches = rules.filter(rule => rule.mode === 'enforced' && rule.companyKey === source.companyKey
    && standingInstructionMatches(rule, source) && rule.actions.some(action => action.kind === 'non_job_dispatch'
      && nonJobText(action.partyName) === nonJobText(source.partyName) && nonJobText(action.itemName) === nonJobText(source.itemName)));
  if (!matches.length) return null;
  return { companyKey: source.companyKey, partyName: source.partyName, itemName: source.itemName,
    rules: matches.map(rule => ({ ruleId: rule.ruleId, version: rule.version })).sort((a,b) => a.ruleId.localeCompare(b.ruleId)) };
}
export function planNonJobDispatch(source, rules, transactions) {
  const policy = nonJobPolicy(source, rules);
  if (!policy) return null;
  const identity = dispatchDocumentIdentity(source), flags = [];
  const block = (code, reason) => flags.push({ code, severity: 'block', reason });
  const quantity = number(source.quantity), date = String(source.voucherDate || '');
  if ((!identity.delivery && source.linkedDnNos) || /return/i.test(source.voucherTypeName || ''))
    block('non_job_linked_document_review', 'The referenced delivery must be verified and linked before billing; it cannot create another physical entry.');
  if (!(quantity > 0) || !Number.isFinite(quantity)) block('non_job_quantity_missing', 'A positive source quantity is still required; there is no production-order quantity limit.');
  if (!identity.documentNumber || !identity.transactionKey || !/^\d{4}-\d{2}-\d{2}$/.test(date)
    || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10) !== date)
    block('non_job_document_missing', 'Invoice number, document identity and a valid date are required.');
  if (source.overrides?.quantitySplits?.length) block('non_job_split_review', 'Production order splits do not apply to a non-job sale.');
  const invoiceRows = identity.invoiceNo ? transactions.filter(tx => nonJobText(tx.invoiceNo) === nonJobText(identity.invoiceNo)) : [];
  const same = tx => Number.isSafeInteger(Number(tx.id)) && Number(tx.id) > 0 && tx.isAdhoc === true && number(tx.jobCardNo) === 0 && tx.jobCardId == null && tx.dispatchOrderId == null
    && tx.dispatchType === 'Invoice' && tx.isBillable === true && !nonJobText(tx.dnNo) && !nonJobText(tx.linkedDnNos)
    && nonJobText(tx.partyName) === nonJobText(source.partyName)
    && nonJobText(tx.itemName) === nonJobText(source.itemName) && number(tx.dispatchQty) === quantity && number(tx.effectiveQty) === quantity
    && String(tx.dispatchDate || '').slice(0,10) === date
    && (source.invoiceBilling?.jobValue == null && source.amount == null || number(tx.jobValue) === number(source.invoiceBilling?.jobValue ?? source.amount));
  const exact = invoiceRows.length === 1 && same(invoiceRows[0]) ? invoiceRows[0] : null;
  if (!exact && planDeliveryReconciliation(source, transactions, { nonJob: true }))
    block('non_job_existing_delivery', 'This physical delivery already exists. Recheck to link or verify that entry instead of dispatching again.');
  if (invoiceRows.length && !exact) block('non_job_existing_invoice_conflict', 'This invoice number already exists with different, incomplete or ambiguous ERP identity/quantity. Reconcile it instead of creating another entry.');
  if (!exact && transactions.some(tx => nonJobText(tx.challanNo) === nonJobText(identity.transactionKey)))
    block('non_job_existing_challan', 'This challan already exists in ERP. Verify that document before posting a non-job sale.');
  const amount = source.invoiceBilling?.jobValue ?? source.amount;
  if (!identity.delivery && amount != null && (!Number.isFinite(number(amount)) || number(amount) < 0)) block('non_job_invoice_value_invalid', 'Invoice amount must come from valid source billing evidence.');
  const rate = source.rate == null ? null : String(source.rate).split('/')[0].trim();
  if (!identity.delivery && rate != null && (!Number.isFinite(number(rate)) || number(rate) < 0)) block('non_job_invoice_rate_invalid', 'Invoice rate must come from valid source billing evidence.');
  let payloads = [];
  if (!flags.length && !exact) {
    const payload = dispatchWirePayload({ challanNo: identity.transactionKey, dispatchDate: date, dispatchQty: String(quantity), effectiveQty: String(quantity),
      itemName: source.itemName, partyName: source.partyName, dispatchType: identity.delivery ? 'Delivery Note' : 'Invoice', jobCardNo: 0, isAdhoc: true, isBillable: !identity.delivery,
      invoiceNo: identity.invoiceNo, dnNo: identity.dnNo, linkedDnNos: '', unit: source.unit || '', poNo: source.poNumber || '',
      ...(!identity.delivery && rate != null ? { rate: String(rate).replaceAll(',', '') } : {}), ...(!identity.delivery && amount != null ? { jobValue: String(amount).replaceAll(',', '') } : {}),
      remarks: `Non-job source document ${identity.documentNumber}.`,
    });
    const instructions = applyStandingInstructions(source, [payload], rules);
    flags.push(...instructions.flags);
    payloads = instructions.payloads.map(payload => ({ ...payload, _nonJobPolicy: policy }));
  }
  return { outcome: flags.length ? 'REVIEW_REQUIRED' : exact ? 'ALREADY_RECORDED' : 'READY_TO_POST',
    ruleResult: 'non_job_dispatch', flags, payloads, policy, existingTransaction: exact,
    duplicate: Boolean(exact), matchedOrders: [], appliedStandingInstructions: policy.rules };
}
export function verifyNonJobTransaction(payload, tx) {
  return Number.isSafeInteger(Number(tx?.id)) && Number(tx?.id) > 0 && tx.isAdhoc === true && number(tx.jobCardNo) === 0 && tx.jobCardId == null && tx.dispatchOrderId == null
    && tx.dispatchType === payload.dispatchType && tx.isBillable === payload.isBillable
    && nonJobText(tx.dnNo) === nonJobText(payload.dnNo) && !nonJobText(tx.linkedDnNos)
    && nonJobText(tx.invoiceNo) === nonJobText(payload.invoiceNo)
    && nonJobText(tx.challanNo) === nonJobText(payload.challanNo) && nonJobText(tx.partyName) === nonJobText(payload.partyName)
    && nonJobText(tx.itemName) === nonJobText(payload.itemName) && number(tx.dispatchQty) === number(payload.dispatchQty)
    && number(tx.effectiveQty) === number(payload.effectiveQty)
    && String(tx.dispatchDate || '').slice(0,10) === payload.dispatchDate
    && ['rate','jobValue'].every(key => payload[key] == null || number(tx[key]) === number(payload[key]));
}
export function nonJobSummary(line, source, plan, transactions, actor) {
  const quantity = number(source.quantity), existing = plan.existingTransaction;
  const additional = existing ? 0 : quantity;
  const summary = { mode: existing ? 'ALREADY_RECORDED' : dispatchDocumentIdentity(source).delivery ? 'NEW_DELIVERY' : 'NON_JOB_INVOICE', nonJob: true,
    canSubmit: plan.outcome !== 'REVIEW_REQUIRED', documentNumber: source.voucherNumber, challanNo: dispatchDocumentIdentity(source).transactionKey,
    itemName: source.itemName, sourceBuyer: source.partyName, erpBuyer: source.partyName, job: null, serial: null,
    documentQuantity: quantity, orderedQuantity: null, alreadyDispatched: existing ? quantity : 0,
    additionalPhysicalQuantity: additional, resultingDispatched: existing ? quantity : additional,
    remainingQuantity: null, tolerancePercent: null, allowedQuantity: null,
    invoiceAmount: dispatchDocumentIdentity(source).delivery ? null : source.invoiceBilling?.jobValue ?? source.amount ?? null, linkedDocuments: existing ? [{ id: existing.id, invoiceNo: existing.invoiceNo, challanNo: existing.challanNo, quantity, physicalQuantity: quantity }] : [],
    issues: plan.flags, policyRules: plan.policy.rules, version: Number(line.version || 0) };
  const token = createHash('sha256').update(JSON.stringify({ id: String(line._id), actor: actor?.userId, version: line.version,
    source: [source.voucherNumber,source.voucherDate,source.partyName,source.itemName,source.quantity,source.rate,source.amount,source.invoiceBilling,source.challanNo,source.invoiceChargeEvidence],
    summary, transactions: [...transactions].sort((a,b)=>Number(a.id)-Number(b.id)), policy: plan.policy })).digest('hex');
  return { ...summary, token };
}
