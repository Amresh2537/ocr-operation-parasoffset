import { dispatchDocumentIdentity } from './dispatch-document-identity.mjs';
import { componentAllocationAction, dispatchComponentAllocationIssue } from './dispatch-component-allocation.mjs';
import { effectiveDispatchSource } from './dispatch-effective-source.mjs';
import { dispatchUserMessage } from './dispatch-user-message.mjs';
import { reviewedBlankChallan, onlyReviewedBlankChallanConflicts } from './dispatch-recheck-evidence.mjs';
const present = value => value != null && String(value).trim() !== '';
const blocking = flag => ['block', 'technical'].includes(flag.severity);
const done = new Set(['POSTED', 'ALREADY_RECORDED']);

export function dispatchSourceIssues(row) {
  const values = effectiveDispatchSource(row);
  if (row.quantityRole === 'charge_only') return [];
  const componentIssue = dispatchComponentAllocationIssue(row);
  const detailed = Boolean(row.reviewHold || row.detailedSalesImportId || row.quantityRole || row.tallySheetEvidence || row.tallySheetPendingReconciliation);
  if (!detailed) return componentIssue ? [componentIssue] : [];
  const accounting = row.quantityRole === 'accounting_only';
  const missing = Object.entries({
    'Invoice / DN number': values.voucherNumber, 'Document date': values.voucherDate,
    'Buyer / party': values.partyName, 'Product description': accounting ? '' : values.itemName || values.description,
    'Physical quantity': !accounting && Number(values.quantity) > 0 ? values.quantity : '',
    'ERP document identifier': dispatchDocumentIdentity(values).transactionKey,
  }).filter(([, value]) => !present(value)).map(([label]) => label);
  const issues = componentIssue ? [componentIssue] : [];
  if (row.tallySheetPendingReconciliation && !onlyReviewedBlankChallanConflicts(row)) issues.push({ code: 'source_identity_conflict',
    reason: row.tallySheetEvidence?.reason || 'Source items or document identity require reconciliation.',
    action: 'Resolve the stated item or document conflict before another ERP request.' });
  const normalize = value => String(value ?? '').replace(/_x000D_/gi, '').replace(/\s+/g, ' ').trim();
  const conflicts = (row.tallySheetEvidence?.conflicts || row.tallyJsonEvidence?.conflicts || row.tallyRecoEvidence?.conflicts || [])
    .filter(item => normalize(item.existing) !== normalize(item.incoming) && !reviewedBlankChallan(row, item));
  if (conflicts.length) issues.push({ code: 'source_export_conflict', reason: 'Conflicting source document values require reconciliation.',
    action: 'Resolve the differing values against the original invoice or delivery note.' });
  if (missing.length) issues.push({ code: 'source_fields_missing', reason: `Missing from source: ${missing.join(', ')}.`,
    fields: missing, action: 'Add these details from the original invoice or delivery challan. Accounting amounts cannot replace physical quantities.' });
  const evidence = row.tallySheetEvidence?.references || row.tallyJsonEvidence?.references || row.tallyRecoEvidence?.references || row.detailedJsonMapping?.evidence || row.detailedJsonEvidence || {};
  if (!componentIssue && evidence.allocationRequired && !row.overrides?.quantitySplits?.length) issues.push({
    code: 'source_allocation_missing', reason: `Item allocation is unresolved for JOB ${(evidence.jobNumbers || evidence.jobs)?.join(', ') || row.jobReference || 'not supplied'} / S.No ${(evidence.serialNumbers || evidence.serials)?.join(', ') || row.serialReference || 'not supplied'}.`,
    action: 'Confirm the product and quantity for each JOB / S.No. For sets, confirm the BOX/TRAY or other component quantities.' });
  const uncertain = row.invoiceContext?.jobNumbersNeedingConfirmation || [];
  if (uncertain.length && !(row.overrides?.values?.jobCardNo && row.overrides?.note?.trim())) issues.push({
    code: 'source_job_confirmation', reason: `Printed JOB ${uncertain.join(', ')} needs confirmation.`,
    action: 'Confirm the correct printed JOB, or save a corrected JOB with a review note.' });
  return issues;
}

const actions = {
  source_component_allocation: componentAllocationAction,
  missing_chalan: 'Supply the invoice or delivery-note identity required by ERP.',
  missing_dispatch_order: 'Correct the JC/S.No and verify the FMS product. A dispatch order is not required for submitting a verified item.',
  existing_dispatch_billing_review: 'Open the existing ERP invoice and check its rate and amount. Do not create another dispatch.',
  party_name_mismatch: 'Compare the Tally and ERP customer. Verify the customer mapping before saving.',
  ambiguous_split: 'Allocate the physical quantity to the correct ERP product orders; the split must match the printed quantity.',
  qty_exceeds_pending: 'Reconcile existing dispatches and the ERP pending balance. Confirm a correction before sending any extra quantity.',
  qty_exceeds_order: 'Confirm the JOB, physical quantity and total ERP order quantity.',
  sno_discrepancy_doc_vs_erp: 'Confirm which JOB / S.No belongs to this product; correct the source or ERP mapping.',
  sno_reuse_different_dn: 'Check the other delivery document before reusing this S.No and physical quantity.',
  dn_invoice_qty_mismatch: 'Reconcile each invoice item quantity with its linked delivery-note allocation.',
  linked_dn_references_cleared: 'Restore or correct the delivery-note references printed on this invoice. Its billing must not add another physical dispatch.',
  dn_referenced_never_written: 'Match and verify the referenced delivery note in ERP first. The invoice will retry automatically.',
  multi_chalan_dedup_gap: 'Reconcile the existing ERP transactions by invoice, DN, JOB, product and quantity; do not resend an unmatched duplicate.',
  item_written_under_different_dn: 'Confirm the correct DN for this already dispatched item.',
  integration_not_configured: 'Restore the ERP connection or credentials. The background worker will retry automatically.',
  received_push_review: 'Resolve the exact delivery, allocation or connection issue above; the worker will recheck the entry.',
  voucher_number_reused: 'Resolve the duplicate source identity for this invoice number before posting.',
  source_review_approval: 'Review the imported source details and corrections, tick the source review confirmation, add a review note, then Save & recheck. This does not post to ERP.',
  write_409_unclassified: 'Verify the existing ERP write outcome before trying again.',
};

export function dispatchPostingStatus(row) {
  const state = row.processingState || 'UNPROCESSED';
  const checkedAt = row.verifiedAt || row.evaluatedAt || row.postingStatus?.checkedAt || null;
  if (state === 'FORCE_CLOSED') return { state: 'FORCE_CLOSED', title: 'Force closed with remarks',
    reason: row.forceClosure?.comment || 'See closure remarks in the entry log.', blockers: [], missingFields: [],
    action: 'Closed by reviewer. No new ERP entry was created by this action.', checkedAt: row.forceClosure?.at || checkedAt };
  if (done.has(state)) return { state: 'RECORDED', title: state === 'POSTED' ? 'Posted and verified in ERP' : 'Already recorded in ERP',
    reason: `ERP transaction ${row.erpTransactionId || row.existingDispatch?.id || 'verified'}. No duplicate will be sent.`, blockers: [], missingFields: [], action: 'No action required.', checkedAt };
  if (row.manualSubmission && ['REJECTED', 'PENDING', 'SUBMITTING'].includes(row.manualSubmission.status)) return {
    state: row.manualSubmission.status === 'REJECTED' ? 'BLOCKED' : 'VERIFYING',
    title: row.manualSubmission.status === 'REJECTED' ? 'Manually approved — ERP rejected' : 'Manually approved — ERP confirmation pending',
    reason: row.manualSubmission.error || 'Manual approval is recorded. ERP acceptance has not been confirmed.',
    blockers: [], missingFields: [], checkedAt,
    action: 'Check the saved ERP response and verify the existing request before any further submission.',
  };
  if (row.quantityRole === 'charge_only') return { state: 'CONTEXT_ONLY', title: 'Charge line — no physical dispatch',
    reason: 'This charge is retained with its invoice and does not add physical dispatch quantity.', blockers: [], missingFields: [], action: 'No separate physical dispatch is needed for this line.', checkedAt };
  if (['POSTING', 'VERIFICATION_REQUIRED'].includes(state)) return { state: 'VERIFYING', title: state === 'POSTING' ? 'ERP write in progress' : 'Verify previous ERP write before continuing',
    reason: row.lastTechnicalError || 'A previous ERP request is being verified. Automatic resend is blocked.', blockers: [], missingFields: [], action: 'The worker checks the previous result before any further write.', checkedAt };
  if (['REJECTED', 'SOURCE_CANCELLED', 'SOURCE_REMOVED', 'SOURCE_OPTIONAL', 'SOURCE_CHANGED_AFTER_POST'].includes(state)) return {
    state: 'HELD', title: state.replaceAll('_', ' '), reason: row.flags?.find(blocking)?.reason || 'Source is rejected, changed, removed or not a final dispatch.',
    blockers: [], missingFields: [], action: 'Review the original source and any existing ERP transaction.', checkedAt };
  const blockers = dispatchSourceIssues(row);
  for (const flag of (row.flags || []).filter(blocking)) {
    let reason = flag.reason || flag.code;
    const evidence = row.erpOrderEvidence;
    const job = row.overrides?.values?.jobCardNo || row.jobReference;
    if (flag.code === 'missing_dispatch_order' && evidence?.orders?.length && String(evidence.jobReference) === String(job) && job) {
      reason = `JOB ${job} has ERP orders for ${evidence.orders.slice(0, 4).map(order => `${order.itemName} (order ${order.id}, pending ${order.pendingQty})`).join('; ')}, but the printed product / S.No does not resolve to a verified allocation. Verify the FMS item; a dispatch order is not required.`;
    }
    blockers.push({ code: flag.code, reason: dispatchUserMessage(reason), action: actions[flag.code] || 'Correct the stated source / ERP conflict, then the worker will recheck the entry.' });
  }
  if (row.lastTechnicalError && !blockers.some(item => item.reason === row.lastTechnicalError)) blockers.push({
    code: 'erp_technical_error', reason: row.lastTechnicalError, action: 'Restore the ERP connection. The worker retries without blindly resending a previous write.' });
  const candidates = row.existingDocumentCandidates || [];
  if (blockers.length && candidates.length && !blockers.some(item => ['existing_dispatch_billing_review', 'existing_invoice_identity_conflict'].includes(item.code))) blockers.unshift({ code: 'existing_document_conflict',
    reason: `ERP already has this invoice / DN: ${candidates.slice(0, 4).map(tx => `transaction ${tx.id}, JOB ${tx.jobCardNo}, ${tx.itemName}, qty ${tx.dispatchQty}, challan ${tx.challanNo}`).join('; ')}. Source: JOB ${row.jobReference || 'missing'}, qty ${row.quantity ?? 'missing'}.`,
    action: 'Confirm the differing JOB, product, quantity or allocation. Existing document evidence prevents a duplicate dispatch.' });
  const unique = [...new Map(blockers.map(item => [item.reason, item])).values()];
  if (unique.length) return { state: 'BLOCKED', title: 'Not pushed — correction required', reason: unique[0].reason,
    blockers: unique, missingFields: [...new Set(unique.flatMap(item => item.fields || []))], action: unique[0].action, checkedAt };
  return { state: 'QUEUED', title: state === 'READY_TO_POST' ? 'Ready for ERP posting' : 'Waiting for automatic ERP matching',
    reason: 'The background queue checks JOB, product, quantity, linked delivery notes and duplicates before posting.', blockers: [], missingFields: [],
    action: 'No manual push is needed while automatic posting is enabled.', checkedAt };
}
