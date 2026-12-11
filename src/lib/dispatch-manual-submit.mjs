import { dispatchDocumentIdentity } from './dispatch-document-identity.mjs';
import { dispatchComponentAllocationIssue } from './dispatch-component-allocation.mjs';
import { applyDispatchValuePolicy } from './dispatch-value-policy.mjs';
import { tokenJobScore } from './job-card-match.mjs';
import { postingPartyMatches } from './dispatch-posting-rules.mjs';
import { fmsEntriesForDispatchSource } from './dispatch-fiscal-year.mjs';

const fail = message => Object.assign(Error(message), { status: 409, code: 'MANUAL_DISPATCH_IDENTITY_REQUIRED' });
export function resolveManualDispatchTarget(source, entries, orders = []) {
  const components = dispatchComponentAllocationIssue(source);
  if (components) throw fail(components.reason);
  const job = Number(source.jobReference), serial = Number(source.serialReference);
  if (!Number.isSafeInteger(job) || job <= 0 || !Number.isSafeInteger(serial) || serial <= 0)
    throw fail('Enter a valid JOB and S.No so the dispatch can update the exact ERP item.');
  const targets = fmsEntriesForDispatchSource(entries, source).filter(entry => Number(entry.jobNo) === job && Number(entry.serialNumber) === serial);
  const legacyPreviousYear = targets.length === 1 && targets[0].jobCardId == null && Boolean(source.overrides?.previousYearJob);
  if (targets.length !== 1 || (!legacyPreviousYear && (!Number.isSafeInteger(Number(targets[0].jobCardId)) || Number(targets[0].jobCardId) <= 0)))
    throw fail('JOB and S.No do not identify one ERP item. Correct them before submitting.');
  const target = targets[0];
  if (!postingPartyMatches(source.partyName, target.partyName)) throw fail(`The selected ERP item belongs to ${target.partyName}. Confirm the correct customer before submitting.`);
  // Packing, dimensions and JOB/S.No lines are not part of the product title.
  // Compare individual title lines as well as wrapped descriptions, otherwise
  // a correct short code loses its match score as source metadata grows.
  const title = value => String(value || '').replace(/^\s*\d+[.)]\s+/, '').trim();
  const evidence = [source.itemName, ...String(source.description || '').split(/\r?\n/), `${source.itemName || ''} ${source.description || ''}`];
  const sourceCode = String(source.itemCode || String(source.description || '').match(/\bISBN\s*[:#-]*\s*([\d-]+)/i)?.[1] || '').replaceAll('-', '').trim();
  const targetCode = String(target.itemCode || '').replaceAll('-', '').trim();
  const confirmedCode = source.overrides?.previousYearJob && sourceCode && targetCode && sourceCode === targetCode;
  if ((sourceCode && targetCode && sourceCode !== targetCode) || !target.itemName || (!confirmedCode && !evidence.some(value => tokenJobScore(title(target.itemName), title(value)) >= 0.8)))
    throw fail(`JOB ${job} / S.No ${serial} is "${target.itemName}" in ERP. It does not match this source product.`);
  const selectedIds = [...new Set((source.overrides?.quantitySplits?.length ? source.overrides.quantitySplits : [{ orderId: source.overrides?.values?.orderId }])
    .map(selection => selection.orderId).filter(value => value != null && value !== ''))];
  const matchingOrders = orders.filter(order => Number(order.jobCardNo) === job && Number(order.jobCardId) === Number(target.jobCardId)
    && postingPartyMatches(order.partyName, target.partyName)
    && String(order.itemName || '').trim().replace(/\s+/g, ' ') === String(target.itemName || '').trim().replace(/\s+/g, ' '));
  if (selectedIds.some(id => !matchingOrders.some(order => Number(order.id) === Number(id))))
    throw fail('The selected dispatch order does not belong to this JOB / S.No item.');
  if (!selectedIds.length && matchingOrders.length > 1) throw fail('Select the correct dispatch order for this ERP item.');
  return { ...target, orders: matchingOrders };
}

// Approval can override business exceptions; ERP identity must still be exact.
export function manualDispatchPayloads(source, line, provenance, target) {
  const components = dispatchComponentAllocationIssue(source) || dispatchComponentAllocationIssue(line);
  if (components) throw fail(components.reason);
  const legacyPreviousYear = target && target.jobCardId == null && source.overrides?.previousYearJob && fmsEntriesForDispatchSource([target], source).length === 1;
  if ((!target?.jobCardId && !legacyPreviousYear) || Number(target.jobNo) !== Number(source.jobReference)
    || Number(target.serialNumber) !== Number(source.serialReference)) throw fail('Resolve the entered JOB and S.No against live ERP before submitting.');
  const identity = dispatchDocumentIdentity(source);
  const values = line.overrides?.values || {};
  const splits = line.overrides?.quantitySplits || [];
  const selections = splits.length ? splits : [{ orderId: values.orderId, quantity: source.quantity }];
  return selections.map(selection => {
    const order = target.orders.find(item => selection.orderId ? Number(item.id) === Number(selection.orderId) : target.orders.length === 1) || {};
    const dispatchType = identity.delivery ? 'Delivery Note' : source.linkedDnNos ? 'Only for Invoice' : 'Invoice';
    const quantity = String(selection.quantity ?? '');
    return Object.fromEntries(Object.entries(applyDispatchValuePolicy({
      challanNo: identity.transactionKey, dispatchDate: source.voucherDate,
      dispatchQty: quantity, effectiveQty: dispatchType === 'Only for Invoice' ? '0' : quantity,
      itemName: target.itemName,
      partyName: target.partyName,
      jobCardNo: source.jobReference ? Number(source.jobReference) || source.jobReference : undefined,
      jobCardId: target.jobCardId == null ? undefined : Number(target.jobCardId),
      dispatchOrderId: order.id,
      serialNumber: source.serialReference || undefined,
      dispatchType, invoiceNo: identity.invoiceNo, dnNo: identity.dnNo,
      linkedDnNos: String(source.linkedDnNos || ''), poNo: target.poNumber || source.poNumber || '', itemCode: target.itemCode || '', unit: source.unit || '',
      rate: source.rate == null ? undefined : String(source.rate),
      jobValue: source.invoiceBilling?.jobValue ?? source.amount,
      isAdhoc: false, isBillable: !identity.delivery,
      createdBy: provenance.createdBy,
      remarks: `Manual approval; ERP JOB/S.No verified; business exceptions approved. [OCR attempt=${provenance.attemptId}; actor=${provenance.actorId}; at=${new Date(provenance.at).toISOString()}]`,
    })).filter(([, value]) => value != null));
  });
}
