"use client";
import { useEffect, useRef } from 'react';

export default function DispatchManualSummary({ summary, busy, onConfirm, onClose }) {
  const dialog = useRef(null);
  useEffect(() => {
    if (summary && !dialog.current?.open) dialog.current?.showModal();
    else if (!summary) dialog.current?.close();
  }, [summary]);
  const modes = { NEW_DELIVERY: 'Record a new physical delivery', NEW_INVOICE: 'Record an invoice with a new physical delivery',
    NON_JOB_INVOICE: 'Non-job invoice — no production order quantity limit',
    INVOICE_ONLY: 'Invoice an existing delivery — no additional physical quantity',
    ALREADY_RECORDED: 'Already recorded — no new ERP entry', LINK_DELIVERY: 'Link this D/N to the recorded invoice — no additional physical quantity' };
  const number = value => value == null || !Number.isFinite(Number(value)) ? 'Not verified' : Number(value).toLocaleString('en-IN');
  return <dialog ref={dialog} className="dispatch-save-dialog" aria-labelledby="dispatch-manual-summary-title" onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <header><div><p className="dispatch-save-eyebrow">BEFORE SAVING</p><h2 id="dispatch-manual-summary-title">Review quantity summary</h2></div><button type="button" className="dispatch-save-close" aria-label="Close quantity summary" disabled={busy} onClick={onClose}>×</button></header>
    {summary && <>
      <p><strong>{summary.documentNumber}</strong> · Challan {summary.challanNo}</p>
      <p>{summary.nonJob ? 'Non-job sale — no production JC/S.No required' : `JOB ${summary.job} / S.No ${summary.serial}`} · {summary.itemName}</p>
      <p>Source buyer: {summary.sourceBuyer}<br />ERP buyer: {summary.erpBuyer}</p>
      <p><strong>{summary.mode === 'ALREADY_RECORDED' && !summary.canSubmit ? 'Existing ERP record found — verification needs attention' : modes[summary.mode]}</strong></p>
      {summary.balanceVerified === false && <p role="alert">ERP item balance reports {number(summary.balanceDispatchedQuantity)} dispatched; transaction history totals {number(summary.historyDispatchedQuantity)}. Cumulative quantities are not verified. Resolve the difference before confirming.</p>}
      <table className="dispatch-manual-summary-table"><tbody>{[
        ...(!summary.nonJob && !summary.deliveryReconciliation ? [['Order quantity', summary.orderedQuantity]] : []), ['Document quantity', summary.documentQuantity],
        [summary.nonJob || summary.deliveryReconciliation ? 'Already recorded for this delivery/document' : 'Already dispatched in ERP', summary.alreadyDispatched], ['Additional physical quantity from this action', summary.additionalPhysicalQuantity],
        [summary.nonJob || summary.deliveryReconciliation ? 'Physical quantity for this delivery/document after saving' : 'Dispatched after this action', summary.resultingDispatched],
        ...(!summary.nonJob && !summary.deliveryReconciliation ? [['Remaining order quantity', summary.remainingQuantity]] : []),
      ].map(([label, value]) => <tr key={label}><th scope="row">{label}</th><td>{number(value)}</td></tr>)}</tbody></table>
      {summary.invoiceAmount != null && <p>Invoice amount: {number(summary.invoiceAmount)}. D/Ns carry no invoice value.</p>}
      {summary.excessQuantity > 0 && <p>Quantity above the original order: <strong>{number(summary.excessQuantity)}</strong>. It must be covered by the saved client tolerance.</p>}
      {!summary.nonJob && !summary.deliveryReconciliation && <p>Saved client tolerance: {number(summary.tolerancePercent)}% · Maximum allowed cumulative quantity: {number(summary.allowedQuantity)}</p>}
      {summary.linkedDocuments?.length > 0 && <section><h3>Existing ERP documents</h3><ul>{summary.linkedDocuments.map(tx => <li key={tx.id}>#{tx.id} · {tx.dnNo || tx.invoiceNo} · Challan {tx.challanNo} · {number(tx.quantity)} units; physical quantity counted: {number(tx.physicalQuantity)}</li>)}</ul></section>}
      {summary.issues?.length > 0 && <section role="alert"><h3>Saving is blocked</h3><ul>{summary.issues.map((issue, index) => <li key={index}>{issue.reason}</li>)}</ul></section>}
      <p>{summary.nonJob ? 'ERP invoice identity, source quantity and invoice amount are checked again when you confirm.' : 'ERP history and balances are checked again when you confirm. Linked invoices add billing without counting a delivery again.'}</p>
    </>}
    <footer><button type="button" disabled={busy} onClick={onClose}>Back to entry</button><button type="button" disabled={busy || !summary?.canSubmit} onClick={onConfirm}>{busy ? 'Verifying…' : summary?.mode === 'ALREADY_RECORDED' ? 'Confirm existing record' : 'Confirm & save'}</button></footer>
  </dialog>;
}
