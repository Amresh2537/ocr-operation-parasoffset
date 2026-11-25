"use client";

import { useEffect, useRef } from 'react';
import { dispatchSaveFeedback } from '@/lib/dispatch-save-feedback.mjs';

export default function DispatchErpSaveDialog({ result, onClose, fix, setFix, lookup, orders, searchJob, checkJob, busy, onRecheck, onSave }) {
  const dialog = useRef(null);
  useEffect(() => {
    if (result && !dialog.current?.open) dialog.current?.showModal();
    else if (!result) dialog.current?.close();
  }, [result]);
  const row = result?.row;
  const editable = result?.canEdit && row && ['UNPROCESSED', 'REVIEW_REQUIRED', 'READY_TO_POST', 'ERROR', 'SOURCE_OPTIONAL'].includes(row.processingState);
  const feedback = dispatchSaveFeedback(row, result?.issues);
  return <dialog ref={dialog} className={`dispatch-save-dialog${result?.success ? ' dispatch-save-success' : ''}`} aria-labelledby="dispatch-save-title" onCancel={event => { if (busy) event.preventDefault(); else onClose(); }}>
    <header><div><p className="dispatch-save-eyebrow">SELECTED ENTRY</p><h2 id="dispatch-save-title">{result?.title}</h2></div><button type="button" className="dispatch-save-close" aria-label="Close ERP save" disabled={busy} onClick={onClose}>×</button></header>
    <section className="dispatch-save-item">
      <strong>{row?.voucherNumber || result?.voucher}</strong><p>{row?.description || row?.itemName}</p><p>{row?.partyName}</p>
      {row && <dl><div><dt>JOB / S.No</dt><dd>{row.jobReference || 'Missing'} / {row.serialReference || 'Missing'}</dd></div><div><dt>Quantity</dt><dd>{row.quantity} {row.unit}</dd></div><div><dt>Date</dt><dd>{row.voucherDate}</dd></div></dl>}
    </section>
    {row?.serialAllocation && <section className="dispatch-save-item"><h3>Verified ERP allocation</h3><p>JOB {row.serialAllocation.jobNo} / S.No {row.serialAllocation.serialNumber}: <strong>{row.serialAllocation.orderQty} ordered</strong></p><p>{row.serialAllocation.itemName}</p>{row.serialAllocation.excludedOrders?.map(order => <p key={order.id}>Order #{order.id}: {order.orderQty} ordered / {order.pendingQty} pending — excluded because it does not match this S.No allocation.</p>)}</section>}
    <section className="dispatch-save-issues" aria-live="polite"><h3>{result?.canEdit ? 'What needs fixing' : 'ERP result'}</h3><ul>{feedback.issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul></section>
    {editable && <form className="dispatch-save-manual" onSubmit={event => { event.preventDefault(); onRecheck(); }}>
      <h3>Enter / correct details manually</h3><p>{feedback.nextStep}</p>
      <fieldset disabled={busy}>
        <label>JOB number<div className="dispatch-save-job"><input value={fix.jobCardNo} onChange={event => searchJob(event.target.value)} inputMode="numeric" /><button type="button" disabled={!fix.jobCardNo || lookup?.loading} onClick={checkJob}>{lookup?.loading ? 'Checking...' : 'Check ERP'}</button></div></label>
        {lookup && <p role="status">{lookup.loading ? 'Loading ERP orders...' : lookup.error || (orders.length ? `${orders.length} ERP order(s) found. Choose the matching product.` : 'No dispatch orders found. Check the JOB or create its dispatch order in ERP first.')}</p>}
        <label>ERP dispatch order<select value={fix.orderId} disabled={lookup?.loading} onChange={event => setFix(current => ({ ...current, orderId: event.target.value }))}><option value="">Select a verified ERP order</option>{orders.map(order => <option key={order.id} value={String(order.id)}>#{order.id} · JOB {order.jobCardNo} · {order.itemName} · Pending {order.pendingQty}</option>)}</select></label>
        <label>Physical dispatch quantity<input type="number" min="0" step="any" value={fix.quantity ?? String(row.quantity ?? '')} onChange={event => setFix(current => ({ ...current, quantity: event.target.value }))} /></label>
        <p>Source quantity: {row.originalQuantity ?? row.quantity} {row.unit}. Correct only a document/extraction mistake and explain it below. The original source is retained. Changing quantity cannot override another S.No or an exhausted ERP balance.</p>
        <div className="dispatch-save-fields"><label>S.No<input value={fix.serialReference || ''} onChange={event => setFix(current => ({ ...current, serialReference: event.target.value }))} /></label><label>Challan number<input value={fix.challanNo || ''} onChange={event => setFix(current => ({ ...current, challanNo: event.target.value }))} /></label></div>
        <label>Linked DN references<input value={fix.linkedDnNos || ''} onChange={event => setFix(current => ({ ...current, linkedDnNos: event.target.value }))} placeholder="Only if this invoice references delivery notes" /></label>
        <label>Review note<textarea value={fix.note || ''} onChange={event => setFix(current => ({ ...current, note: event.target.value }))} placeholder="Explain your correction" /></label>
        {row.reviewHold && <label className="dispatch-save-confirm"><input type="checkbox" checked={Boolean(fix.confirmSourceReview)} onChange={event => setFix(current => ({ ...current, confirmSourceReview: event.target.checked }))} />I checked these details against the original source.</label>}
      </fieldset>
      <footer><button type="submit" disabled={busy || lookup?.loading}>{busy ? 'Checking...' : 'Save details & recheck'}</button><button type="button" disabled={busy || lookup?.loading} onClick={onSave}>Save in ERP</button></footer>
      <p>Save in ERP saves your corrections, checks required details and posts if all checks pass. Save details &amp; recheck is optional and only validates.</p>
    </form>}
    {!editable && <footer><button type="button" disabled={busy} onClick={onClose}>OK</button></footer>}
  </dialog>;
}
