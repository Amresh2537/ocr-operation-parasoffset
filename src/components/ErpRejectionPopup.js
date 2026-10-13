'use client';
import { useEffect, useState } from 'react';
import { rejectionReason } from '@/lib/erp-rejection.mjs';
import { sourceReviewInputs } from '@/lib/review-flow.mjs';
import { eligibleMachines } from '@/lib/production-policy.mjs';

async function call(url, body) {
  const response = await fetch(url, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error || 'Request failed'), result);
  return result;
}
const initialDraft = row => ({ ...row, quantity: row.quantity ?? '', jobCardNumber: row.jobCardNumber || '', jobCardKey: row.jobCardKey || '', selectedOperationId: row.selectedOperationId || '', actualMachineId: row.actualMachineId || '', workDate: String(row.workDate || '').slice(0, 10), shift: row.shift || 'Day', reviewNote: '', conflictResolutionNote: row.jobIdentityResolution?.note || '' });

export default function ErpRejectionPopup({ row, onClose, onDone, position = '', suggestion = null }) {
  const [draft, setDraft] = useState(() => initialDraft(row));
  const [current, setCurrent] = useState(row);
  const [options, setOptions] = useState(null);
  const [confirmed, setConfirmed] = useState(false);
  const [override, setOverride] = useState(false);
  const [warning, setWarning] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const uncertain = current.status === 'VERIFICATION_REQUIRED' || current.status === 'SENDING';
  const reason = rejectionReason(uncertain ? 'needs_verification' : current.submissionError?.reasonCode, current.submissionError?.validatorReason);
  useEffect(() => {
    if (!Number(draft.jobCardNumber) || uncertain) return;
    const controller = new AbortController();
    fetch(`/api/erp/job-cards/${Number(draft.jobCardNumber)}/options${draft.jobCardKey ? `?cardKey=${encodeURIComponent(draft.jobCardKey)}` : ''}`, { cache: 'no-store', signal: controller.signal }).then(async response => {
      const body = await response.json();
      if (!response.ok) throw new Error('ERP options unavailable. Check JC and financial year.');
      setOptions(body);
    }).catch(error => { if (error.name !== 'AbortError') setError(error.message); });
    return () => controller.abort();
  }, [draft.jobCardNumber, draft.jobCardKey, uncertain]);
  function change(patch) { setDraft(value => ({ ...value, ...patch })); setConfirmed(false); setOverride(false); setWarning(null); setError(''); }
  const machines = options ? eligibleMachines(options.machines, draft) : [];
  const ready = confirmed && draft.reviewNote.trim().length >= 8 && options?.card && Number(draft.quantity) > 0 && options.operations.some(item => Number(item.operationId) === Number(draft.selectedOperationId)) && machines.some(item => Number(item.id) === Number(draft.actualMachineId));
  async function resubmit() {
    setBusy(true); setError('');
    try {
      let result;
      if (warning) {
        result = await call(`/api/entries/${row.id}/save`, { warningConfirmationToken: warning.warningConfirmationToken, overQuantityOverride: override, resolutionRemark: draft.reviewNote });
      } else {
        const source = { ...row, ...draft, attemptId: null, status: 'PENDING_REVIEW', jobCardNumber: Number(draft.jobCardNumber), selectedOperationId: Number(draft.selectedOperationId), actualMachineId: Number(draft.actualMachineId), quantity: Number(draft.quantity), jobCardKey: options.card.cardKey };
        const fields = ['clientName', 'jobName', 'jobNameSearch', 'reference', 'sourceMachineName', 'shift', 'processType', 'colour', 'printSpec', 'workDate', 'unit', 'side', 'operator'];
        const review = { ...Object.fromEntries(fields.map(field => [field, source[field] || null])), jobNumber: Number(source.jobNumber) || null, jobCardNumber: source.jobCardNumber, jobCardKey: source.jobCardKey, selectedOperationId: source.selectedOperationId, actualMachineId: source.actualMachineId, quantity: source.quantity, remarks: source.remarks || 'ERP rejection corrected by reviewer', reviewNote: draft.reviewNote, conflictResolutionNote: draft.conflictResolutionNote, jobNumberMatchConfirmed: confirmed, resolutions: sourceReviewInputs(source, options.card, draft.reviewNote).map(value => value.code === 'job_identity_conflict' ? { ...value, remark: draft.conflictResolutionNote || draft.reviewNote } : value) };
        result = await call(`/api/entries/${row.id}/fix-resubmit`, { rejectionAttemptId: current.attemptId || row.attemptId, confirmed, review });
      }
      if (result.status === 'ERP_REJECTED' || result.status === 'VERIFICATION_REQUIRED') {
        const body = await call(`/api/entries/groups?rowId=${row.id}`);
        setCurrent(body.row); setWarning(null); setConfirmed(false); setOverride(false);
        setError(rejectionReason(result.reasonCode, result.message).message);
        return;
      }
      await onDone(result);
    } catch (error) {
      if (error.requiresConfirmation && error.warningConfirmationToken) { setWarning(error); setOverride(false); }
      else setError(rejectionReason(error.reasonCode, error.message).message);
    } finally { setBusy(false); }
  }
  return <div className="issue-popup-backdrop"><section className="issue-popup" role="dialog" aria-modal="true" aria-labelledby="erp-rejection-title">
    <div className="modal-head"><div><h2 id="erp-rejection-title">{uncertain ? 'Needs Verify' : 'Fix ERP rejection'} {position}</h2><p>{reason.message}</p></div><button className="close" disabled={busy} onClick={onClose} aria-label="Close">×</button></div>
    <div className="issue-popup-body">{suggestion ? <div><span className="pill">{suggestion.label} · {suggestion.confidence}%</span><p>{suggestion.explanation} {suggestion.fix}</p><small>{suggestion.reason} · Reviewer confirmation required</small></div> : null}<p>{row.fileName} · Page {row.page} · {row.sourceRow} · {row.jobName} · JC {row.jobCardNumber}</p>
      {uncertain ? <button className="btn" disabled={busy} onClick={async () => { setBusy(true); try { await call(`/api/entries/${row.id}/verify`, {}); await onDone({ status: 'SAVED' }); } catch { setError('The ERP completion has not been verified. Verify it before resubmitting.'); } finally { setBusy(false); } }}>Verify ERP</button> : <>
        <div className="form-grid"><label>Quantity<input className="input" type="number" min="0.01" step="any" value={draft.quantity} onChange={event => change({ quantity: event.target.value })} /></label>
        <label>ERP JC<input className="input" type="number" min="1" value={draft.jobCardNumber} onChange={event => { setOptions(null); change({ jobCardNumber: event.target.value, jobCardKey: '', selectedOperationId: '', actualMachineId: '' }); }} /></label>
        <label>Operation<select className="input" value={draft.selectedOperationId} onChange={event => change({ selectedOperationId: event.target.value })}><option value="">Choose operation</option>{options?.operations.map(item => <option key={item.operationId} value={item.operationId}>{item.operationName} · {item.component || 'Item not recorded'} · #{item.operationId}</option>)}</select></label>
        <label>Machine<select className="input" value={draft.actualMachineId} onChange={event => change({ actualMachineId: event.target.value })}><option value="">Choose machine</option>{machines.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label>Production date<input className="input" type="date" value={draft.workDate} onChange={event => change({ workDate: event.target.value })} /></label><label>Shift<select className="input" value={draft.shift} onChange={event => change({ shift: event.target.value })}><option>Day</option><option>Night</option></select></label></div>
        <label>Correction remark (8+ characters)<textarea className="input textarea" value={draft.reviewNote} maxLength={1000} onChange={event => change({ reviewNote: event.target.value })} /></label>
        <label>Job name/party conflict note, if needed<textarea className="input textarea" value={draft.conflictResolutionNote} maxLength={1000} onChange={event => change({ conflictResolutionNote: event.target.value })} /></label>
        {warning ? <div role="alert">{warning.overQuantity ? <p>Qty {warning.overQuantity.completedQty}, pending {warning.overQuantity.pendingQty}, excess {warning.overQuantity.excessQty}</p> : null}{warning.warnings?.map(message => <p key={message}>{message}</p>)}{warning.overQuantity?.excessQty > 0 ? <label><input type="checkbox" checked={override} onChange={event => setOverride(event.target.checked)} />Approve this row’s excess quantity</label> : null}</div> : null}
        <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />I checked this row, PDF Job No match, JC, operation, machine and correction.</label>
      </>}{error ? <p role="alert">{error}</p> : null}</div>
    <div className="modal-footer"><button className="btn secondary" disabled={busy} onClick={onClose}>Leave pending</button>{!uncertain ? <><button className="btn secondary" disabled={busy || !ready || (warning?.overQuantity?.excessQty > 0 && !override)} onClick={resubmit}>Retry current values</button><button className="btn" disabled={busy || !ready || (warning?.overQuantity?.excessQty > 0 && !override)} onClick={resubmit}>Fix &amp; resubmit</button></> : null}</div>
  </section></div>;
}
