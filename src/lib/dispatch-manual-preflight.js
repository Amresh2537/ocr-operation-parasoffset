import "server-only";
import { dispatchSourceReferences } from '../../bridge/dispatch-references.mjs';
import { normalizeStoredDispatchLine } from './dispatch-source-refresh.mjs';
import { previousYearJobProof } from './dispatch-fiscal-year.mjs';
import { resolveManualDispatchTarget, manualDispatchPayloads } from './dispatch-manual-submit.mjs';
import { planManualDispatch, manualSummaryToken } from './dispatch-manual-summary.mjs';
import { findFmsEntries, listDispatchOrders, listDispatchTransactions, readDispatchItemBalance } from './dispatch-erp-client';
import { listPostingRules } from './dispatch-posting-rules.mjs';
import { allocatePairedInvoiceValues } from './dispatch-invoice-billing.mjs';

export async function manualDispatchContext(db, line, corrections, actor, provenance) {
  if (line.sourcePresent === false) throw Object.assign(Error('The source document is no longer present. Reconcile it before saving.'), { status: 409 });
  if (['charge_only', 'accounting_only'].includes(line.quantityRole))
    throw Object.assign(Error('This is a charge or accounting row. Review the physical invoice item; this row cannot add delivery quantity.'), { status: 409 });
  const overrides = { ...line.overrides, values: { ...line.overrides?.values, ...corrections.values },
    quantitySplits: corrections.quantitySplits ?? line.overrides?.quantitySplits ?? [] };
  const reviewed = { ...line, overrides };
  const sourceFor = () => dispatchSourceReferences(normalizeStoredDispatchLine(reviewed));
  let source = sourceFor();
  if (!/^[1-9]\d*$/.test(String(source.jobReference || '')) || !/^[1-9]\d*$/.test(String(source.serialReference || '')))
    throw Object.assign(Error('Enter a valid JOB and S.No to check the current ERP item and quantity summary.'), { status: 409 });
  const [entries, orders] = await Promise.all([
    findFmsEntries({ jobNo: source.jobReference, serialNumber: source.serialReference, voucherDate: source.voucherDate,
      includePreviousYears: Boolean(corrections.previousYearEntryId || overrides.previousYearJob) }),
    listDispatchOrders({ jobCardNo: source.jobReference }),
  ]);
  if (corrections.previousYearEntryId === null) delete overrides.previousYearJob;
  if (corrections.previousYearEntryId) overrides.previousYearJob = previousYearJobProof(source, entries, corrections.previousYearEntryId, actor);
  source = sourceFor();
  const target = resolveManualDispatchTarget(source, entries, orders);
  const payloads = manualDispatchPayloads(source, reviewed, provenance, target);
  if (payloads.length > 1 && !/delivery|^dn$/i.test(source.voucherTypeName || '')
    && (source.invoiceBilling?.jobValue != null || source.amount != null)) {
    const values = allocatePairedInvoiceValues([{ ...source, invoiceBilling: undefined,
      amount: source.invoiceBilling?.jobValue ?? source.amount, proposedPayloads: payloads }]);
    for (const payload of payloads) payload.jobValue = values.get(payload);
  }
  return { overrides, source, target, payloads };
}

export async function manualDispatchPlan(db, line, context, actor) {
  const { source, target, payloads } = context;
  const [transactions, balance, rules, uncertain, localDeliveries] = await Promise.all([
    listDispatchTransactions({ jobCardNo: String(target.jobNo) }), readDispatchItemBalance(target),
    listPostingRules(db, { companyKey: line.companyKey }),
    db.collection('dispatch_lines').find({ companyKey: line.companyKey, _id: { $ne: line._id },
      processingState: { $in: ['POSTING', 'VERIFICATION_REQUIRED'] } },
    { projection: { jobReference: 1, writePayloads: 1, proposedPayloads: 1 } }).toArray(),
    /delivery|^dn$/i.test(source.voucherTypeName || '') || source.linkedDnNos ? []
      : db.collection('dispatch_lines').find({ companyKey: line.companyKey, _id: { $ne: line._id }, sourcePresent: true,
        voucherTypeName: /delivery|^dn$/i, processingState: { $nin: ['SOURCE_REMOVED', 'SOURCE_CANCELLED', 'REJECTED', 'FORCE_CLOSED'] },
        $or: [{ challanNo: payloads[0]?.challanNo }, { 'overrides.values.challanNo': payloads[0]?.challanNo }, { 'invoiceContext.dispatchDocumentNumber': payloads[0]?.challanNo }],
      }).limit(101).toArray(),
  ]);
  const plan = planManualDispatch({ source, target, payloads, transactions, balance, rules });
  const matchingNotes = localDeliveries.map(row => dispatchSourceReferences(normalizeStoredDispatchLine(row)))
    .filter(note => String(note.jobReference) === String(source.jobReference) && String(note.serialReference) === String(source.serialReference));
  if (localDeliveries.length > 100 || matchingNotes.length > 1 || matchingNotes.some(note => Number(note.quantity) !== Number(source.quantity))
    || (matchingNotes.length && plan.summary.mode === 'NEW_INVOICE')) {
    plan.summary.issues.push({ code: 'source_delivery_unverified', reason: 'A source D/N uses this challan, but its quantity is different, ambiguous or not yet verified in ERP. Record or reconcile that delivery first; this invoice must not add another physical quantity.' });
    plan.summary.canSubmit = false;
  }
  if (uncertain.some(row => (row.writePayloads || row.proposedPayloads || []).some(payload =>
    Number(payload.jobCardNo) === Number(target.jobNo) && String(payload.itemName).trim() === String(target.itemName).trim()))) {
    plan.summary.issues.push({ code: 'existing_write_unverified', reason: 'A previous save on this item is awaiting ERP verification. Verify that result before another entry.' });
    plan.summary.canSubmit = false;
  }
  return { ...plan, transactions, balance, rules, token: manualSummaryToken(line, source, plan, transactions, balance, rules, actor) };
}

export function assertManualSummary(plan, token) {
  if (!plan.summary.canSubmit) throw Object.assign(Error(plan.summary.issues.map(issue => issue.reason).join(' ')), { status: 409, code: 'MANUAL_QUANTITY_BLOCKED' });
  if (token && token !== plan.token) throw Object.assign(Error('The entry, ERP balance or rules changed. Review a fresh quantity summary before confirming.'), { status: 409, code: 'MANUAL_SUMMARY_STALE' });
}
