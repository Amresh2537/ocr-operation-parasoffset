import { dispatchDocumentIdentity } from './dispatch-document-identity.mjs';
export function dispatchReviewFields(row) {
  const values = row.overrides?.values || {};
  const codes = new Set((row.flags || []).filter(flag => flag.severity !== 'visibility').map(flag => flag.code));
  return {
    challan: !dispatchDocumentIdentity({ ...row, ...values }).transactionKey,
    job: !row.automaticMatch && (!String(values.jobCardNo || row.jobReference || '').trim() || ['missing_dispatch_order', 'sno_discrepancy_doc_vs_erp', 'ambiguous_split'].some(code => codes.has(code))),
    serial: codes.has('sno_discrepancy_doc_vs_erp') || (!row.automaticMatch && !row.serialReference && Boolean(row.suggestedMatch?.serialReference)),
    dn: ['dn_referenced_never_written', 'dn_invoice_qty_mismatch', 'linked_dn_references_cleared'].some(code => codes.has(code)),
  };
}
