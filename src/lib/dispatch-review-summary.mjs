import { dispatchSourceIssues } from './dispatch-posting-status.mjs';
const present = value => value !== undefined && value !== null && String(value).trim() !== '';
const unique = values => [...new Set((values || []).filter(present).map(String))];
export function dispatchReviewSummary(row) {
  const values = row.overrides?.values || {};
  row = { ...row, ...values, jobReference: values.jobCardNo ?? row.jobReference };
  const context = row.invoiceContext || {};
  const evidence = row.tallySheetEvidence?.references || row.tallyJsonEvidence?.references || row.tallyRecoEvidence?.references || row.detailedJsonMapping?.evidence || row.detailedJsonEvidence || {};
  const charge = row.quantityRole === 'charge_only';
  const jobs = unique([row.jobReference, ...(evidence.jobNumbers || evidence.jobs || []), ...(context.jobNumbers || [])]);
  const serials = unique([row.serialReference, ...(evidence.serialNumbers || evidence.serials || [])]);
  const source = [
    ['Invoice / DN number', row.voucherNumber, true], ['Document date', row.voucherDate, true],
    ['Buyer / party', row.partyName, true], ['Consignee', context.consignee, false],
    ['Product description', row.itemName && row.quantityRole !== 'accounting_only' ? [row.itemName,row.description].filter(Boolean).join(' · ') : '', true],
    ['JOB', jobs.join(', '), false], ['S.No', serials.join(', '), false],
    ['LOT', row.lotReference || context.lotNumbers?.join(', '), false], ['PO', row.poNumber || context.poNumber, false],
    ['Challan / dispatch document', row.challanNo || context.dispatchDocumentNumber, false], ['Linked DN', row.linkedDnNos, false],
    ['Physical quantity', charge ? 'Charge only — excluded' : row.physicalQuantity ?? row.physicalQuantityCandidate ?? row.quantity, !charge],
    ['Unit', row.unit || context.physicalUnit, false], ['Rate', row.rate, false], ['Amount', row.amount, false],
    ['Buyer GSTIN', context.buyerGstin, false],
    ['Dispatch document number', context.dispatchDocumentNumber, false],
    ['Billing value excluding GST', row.invoiceBilling?.jobValue, false],
  ].map(([label,value,required]) => ({label,value,required,available:present(value)}));
  const reasons = [];
  const missing = source.filter(field => field.required && !field.available);
  if (missing.length) reasons.push({ category:'Missing source detail', reason:`Not supplied: ${missing.map(f=>f.label).join(', ')}.` });
  if (evidence.allocationRequired || (jobs.length > 1 && !row.jobReference) || (serials.length > 1 && !row.serialReference))
    reasons.push({category:'Ambiguous allocation',reason:'Multiple JOB/S.No references require a verified item allocation.'});
  if (context.jobNumbersNeedingConfirmation?.length) reasons.push({category:'Source confirmation',reason:`Confirm printed JOB reference: ${context.jobNumbersNeedingConfirmation.join(', ')}.`});
  if (!charge && context.quantityVerification === 'source_verification_required')
    reasons.push({category:'Quantity verification',reason:'Physical quantity/unit has not reconciled with a unique linked DN in the source.'});
  for (const flag of (row.flags || []).filter(f=>['block','technical'].includes(f.severity))) {
    if (flag.code?.startsWith('detailed_source_')) continue;
    const category = /qty|quantity/.test(flag.code) ? 'Quantity conflict' : /duplicate|dedup/.test(flag.code) ? 'Duplicate verification' : /dn_|chalan/.test(flag.code) ? 'Challan verification' : /dispatch_order|sno|job|split/.test(flag.code) ? 'ERP order matching' : 'Review required';
    reasons.push({category,reason:flag.reason});
  }
  const completed = ['POSTED','ALREADY_RECORDED'].includes(row.processingState);
  const deliveryMatched = row.ruleResult === 'same_physical_delivery' && row.deliveryReconciliation;
  if (!completed && !row.automaticMatch && !row.proposedPayloads?.length && !deliveryMatched)
    reasons.push({category:'ERP match pending',reason:charge ? 'Charge context is preserved; do not add this quantity to physical dispatch.' : 'Fresh ERP Job Card, product/order, duplicate and remaining-quantity checks are pending.'});
  return { source, reasons: [...new Map(reasons.map(r=>[r.reason,r])).values()], charge, completed,
    sourceQuantityVerified: context.quantityVerification === 'source_dn_quantity_match',
    optionalMissing:source.filter(f=>!f.required&&!f.available).map(f=>f.label),
    erpMatched:Boolean(row.automaticMatch || row.proposedPayloads?.length || deliveryMatched),
  };
}

export function dispatchSourcePostingBlock(row) {
  if (row.quantityRole === 'charge_only') return 'This is a charge line; its quantity cannot be posted as physical dispatch.';
  if (row.quantityRole === 'accounting_only') return 'Original product details and physical quantity/unit are missing from this accounting record.';
  const issues = dispatchSourceIssues(row);
  if (issues.length) return issues.map(issue => issue.reason).join(' ');
  return null;
}
