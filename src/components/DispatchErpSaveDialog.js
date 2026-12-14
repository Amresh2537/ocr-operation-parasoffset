"use client";

import { useEffect, useRef } from 'react';
import { dispatchSaveFeedback, dispatchOrderLookupMessage, dispatchHasMismatch } from '@/lib/dispatch-save-feedback.mjs';
import { dispatchUserMessages, dispatchSaveIssueTitle } from '@/lib/dispatch-user-message.mjs';
import { dispatchDocumentIdentity } from '@/lib/dispatch-document-identity.mjs';
import DispatchPreviousYearJob from '@/components/DispatchPreviousYearJob';
import DispatchReferenceUsage from '@/components/DispatchReferenceUsage';

export default function DispatchErpSaveDialog({ result, onClose, fix, setFix, lookup, orders, searchJob, checkJob, busy, onSave, onApprove, approvalEnabled = false, postingEnabled = true, buyerConfirmation, onConfirmSameCustomer }) {
  const dialog = useRef(null);
  useEffect(() => {
    if (result && !dialog.current?.open) dialog.current?.showModal();
    else if (!result) dialog.current?.close();
  }, [result]);
  const row = result?.row;
  const editable = result?.canEdit && row && ['UNPROCESSED', 'REVIEW_REQUIRED', 'READY_TO_POST', 'ERROR', 'SOURCE_OPTIONAL'].includes(row.processingState);
  const feedback = dispatchSaveFeedback(row, result?.issues, lookup);
  return <dialog ref={dialog} className={`dispatch-save-dialog${result?.success ? ' dispatch-save-success' : ''}`} aria-labelledby="dispatch-save-title" onCancel={event => { if (busy) event.preventDefault(); else onClose(); }}>
    <header><div><p className="dispatch-save-eyebrow">SELECTED ENTRY</p><h2 id="dispatch-save-title">{dispatchSaveIssueTitle(feedback.issues, result?.title)}</h2></div><button type="button" className="dispatch-save-close" aria-label="Close ERP save" disabled={busy} onClick={onClose}>×</button></header>
    <section className="dispatch-save-item">
      <strong>{row?.voucherNumber || result?.voucher}</strong><p>{row?.description || row?.itemName}</p><p>{row?.partyName}</p>
      {row && <dl><div><dt>JOB / S.No</dt><dd>{row.jobReference || 'Missing'} / {row.serialReference || 'Missing'}</dd></div><div><dt>Quantity</dt><dd>{row.quantity} {row.unit}</dd></div><div><dt>Date</dt><dd>{row.voucherDate}</dd></div></dl>}
    </section>
    {result && row && <DispatchReferenceUsage key={`${row.id}:${row.version}:${row.processingState}`} challanNo={fix.challanNo ?? row.challanNo ?? ''} dnNo={dispatchDocumentIdentity(row).dnNo} linkedDnNos={fix.linkedDnNos ?? row.linkedDnNos ?? ''} />}
    {row?.serialAllocation && <section className="dispatch-save-item"><h3>Verified ERP allocation</h3><p>JOB {row.serialAllocation.jobNo} / S.No {row.serialAllocation.serialNumber}: <strong>{row.serialAllocation.orderQty} ordered</strong></p><p>{row.serialAllocation.itemName}</p>{row.serialAllocation.excludedOrders?.map(order => <p key={order.id}>Order #{order.id}: {order.orderQty} ordered / {order.pendingQty} pending — excluded because it does not match this S.No allocation.</p>)}</section>}
    <section className="dispatch-save-issues" aria-live="polite"><h3>{result?.canEdit ? 'What needs fixing' : 'ERP result'}</h3><ul>{dispatchUserMessages(feedback.issues).map((issue, index) => <li key={index}>{issue}</li>)}</ul></section>
    {editable && <form className="dispatch-save-manual" onSubmit={event => { event.preventDefault(); onSave(); }}>
      <h3>Correct Tally details</h3>
      {dispatchHasMismatch(row, lookup) && <p role="alert">This entry cannot be posted because its details do not match ERP. Please correct them here and recheck.</p>}
      <p>{feedback.nextStep}</p>
      <p>Received from Tally: JC {row.jobReference || 'missing'} / S.No {row.serialReference || 'missing'}. Edits are saved separately with your correction history; the original Tally data is retained.</p>
      <fieldset disabled={busy}>
        {lookup?.status === 'serial_mismatch' && <section className="dispatch-save-issues"><h3>ERP product matches with a different S.No</h3>{lookup.suggestedFmsItems.map(item => <div key={item.id ?? item.serialNumber}>
          <p><strong>JC {item.jobNo} / S.No {item.serialNumber}</strong> · {item.itemName} · {item.itemCode} · {item.partyName}</p>
          <button type="button" onClick={() => setFix(current => ({ ...current, serialReference: String(item.serialNumber), orderId: '' }))}>Confirm ERP S.No {item.serialNumber}</button>
        </div>)}<p>Confirm only after checking the product and customer. The corrected S.No will be checked again before posting.</p></section>}
        <label>JOB number<div className="dispatch-save-job"><input value={fix.jobCardNo} onChange={event => searchJob(event.target.value)} inputMode="numeric" /><button type="button" disabled={!fix.jobCardNo || lookup?.loading} onClick={checkJob}>{lookup?.loading ? 'Checking...' : 'Check ERP'}</button></div></label>
        <p role="status">{dispatchOrderLookupMessage(lookup)}</p>
        <label>ERP dispatch order (optional)<select value={fix.orderId} disabled={lookup?.loading} onChange={event => setFix(current => ({ ...current, orderId: event.target.value }))}><option value="">Automatic from JC / S.No</option>{orders.map(order => <option key={order.id} value={String(order.id)}>#{order.id} · JOB {order.jobCardNo} · {order.itemName} · Pending {order.pendingQty}</option>)}</select></label>
        {lookup?.fmsItem && !orders.length && <p>Verified FMS product: <strong>{lookup.fmsItem.itemName}</strong> · Order quantity {lookup.fmsItem.orderQty}. You can leave the order selection blank and click Save &amp; check. No dispatch order will be created.</p>}
        <label>Physical dispatch quantity<input type="number" min="0" step="any" value={fix.quantity ?? String(row.quantity ?? '')} onChange={event => setFix(current => ({ ...current, quantity: event.target.value }))} /></label>
        <p>Source quantity: {row.originalQuantity ?? row.quantity} {row.unit}. Correct only a document/extraction mistake. The original source is retained. To accept an actual dispatch above the ERP balance, explicitly approve the excess quantity below and enter a review note.</p>
        {row.flags?.some(flag => ['qty_exceeds_pending', 'qty_exceeds_order'].includes(flag.code)) && <label className="dispatch-save-confirm"><input type="checkbox" checked={Boolean(fix.confirmQuantityException)} onChange={event => setFix(current => ({ ...current, confirmQuantityException: event.target.checked }))} />I reviewed the document and approve this dispatch quantity above the ERP order or pending balance. A review note is required.</label>}
        <div className="dispatch-save-fields"><label>S.No<input value={fix.serialReference || ''} onChange={event => setFix(current => ({ ...current, serialReference: event.target.value, orderId: '' }))} /></label><label>Challan number<input value={fix.challanNo || ''} onChange={event => setFix(current => ({ ...current, challanNo: event.target.value }))} /></label></div>
        {dispatchDocumentIdentity(row).delivery ? <label>Delivery note number<input value={dispatchDocumentIdentity(row).dnNo} readOnly /><span>Captured from this delivery document. No earlier delivery note is required.</span></label> : <label>Linked DN references<input value={fix.linkedDnNos || ''} onChange={event => setFix(current => ({ ...current, linkedDnNos: event.target.value }))} placeholder="Only if this invoice references delivery notes" /></label>}
        <DispatchPreviousYearJob row={row} lookup={lookup} fix={fix} setFix={setFix} busy={busy} onCheck={checkJob} />
        <label>Review note (optional for Approve &amp; submit)<textarea value={fix.note || ''} onChange={event => setFix(current => ({ ...current, note: event.target.value }))} placeholder="Explain your correction" /></label>
        {row.reviewHold && <label className="dispatch-save-confirm"><input type="checkbox" checked={Boolean(fix.confirmSourceReview)} onChange={event => setFix(current => ({ ...current, confirmSourceReview: event.target.checked }))} />I checked these details against the original source.</label>}
      </fieldset>
      {buyerConfirmation && <div><p>Save using ERP customer: <strong>{buyerConfirmation.partyName}</strong>. Original Tally name will be retained.</p><button type="button" disabled={busy || lookup?.loading} onClick={onConfirmSameCustomer}>Yes, same customer - save it</button></div>}
      <footer><div><strong>{postingEnabled ? 'Save & check' : 'Review only'}</strong><p>{postingEnabled ? 'Saves corrections and posts only after ERP checks pass.' : 'Saves corrections and rechecks. This step does not post.'}</p></div><button type="submit" disabled={busy}>{busy ? 'Checking…' : 'Save & check'}</button>{approvalEnabled && onApprove && <button type="button" className="dispatch-review-approve" disabled={busy} onClick={onApprove}>Approve &amp; submit</button>}</footer>
    </form>}
    {!editable && <footer><button type="button" disabled={busy} onClick={onClose}>OK</button></footer>}
  </dialog>;
}
